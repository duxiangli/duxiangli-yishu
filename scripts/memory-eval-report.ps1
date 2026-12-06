<#
.SYNOPSIS
    只读实战观测脚本：统计 Per-Book memory.db 的章节/归档状态、人工审阅耗时、R8 提取质量与冲突趋势（V4.2）。
.PARAMETER DbPath
    显式指定 Per-Book memory.db 路径；省略时自动扫描常见用户数据目录并选中最近修改的 memory.db。
.PARAMETER SearchRoot
    可选：自定义自动扫描根目录。
.PARAMETER Json
    可选：输出结构化 JSON，便于留档与横向对比。
#>
[CmdletBinding()]
param(
    [string]$DbPath,
    [string]$SearchRoot,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = $utf8NoBom
try {
    [Console]::InputEncoding = $utf8NoBom
    [Console]::OutputEncoding = $utf8NoBom
} catch {
    # 非交互管道环境忽略控制台编码设置失败
}

function Resolve-TargetMemoryDb {
    param(
        [string]$ExplicitPath,
        [string]$CustomRoot
    )

    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw "指定的 memory.db 不存在：$ExplicitPath"
        }
        return (Resolve-Path -LiteralPath $ExplicitPath).Path
    }

    $roots = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($CustomRoot)) {
        if (Test-Path -LiteralPath $CustomRoot -PathType Container) {
            $roots.Add((Resolve-Path -LiteralPath $CustomRoot).Path)
        } else {
            throw "指定的 SearchRoot 目录不存在：$CustomRoot"
        }
    } else {
        $repoRoot = Split-Path -Parent $PSScriptRoot
        $candidates = @(
            (Join-Path $env:APPDATA "砚田 Yanfield"),
            (Join-Path $env:APPDATA "Yanfield"),
            (Join-Path $env:APPDATA "dsh-yanfield"),
            (Join-Path $env:LOCALAPPDATA "砚田 Yanfield"),
            (Join-Path $env:LOCALAPPDATA "Yanfield"),
            (Join-Path $env:USERPROFILE ".yanfield"),
            (Join-Path $repoRoot "data"),
            (Join-Path $repoRoot ".yanfield")
        )
        foreach ($dir in $candidates) {
            if (-not [string]::IsNullOrWhiteSpace($dir) -and (Test-Path -LiteralPath $dir -PathType Container)) {
                $roots.Add($dir)
            }
        }
    }

    $found = New-Object System.Collections.Generic.List[System.IO.FileInfo]
    foreach ($rootDir in $roots) {
        try {
            $hits = Get-ChildItem -LiteralPath $rootDir -Filter "memory.db" -File -Recurse -ErrorAction SilentlyContinue
            foreach ($h in $hits) {
                $found.Add($h)
            }
        } catch {
            # 忽略无权限子目录
        }
    }

    if ($found.Count -eq 0) {
        throw "未在默认数据目录找到 memory.db，请通过 -DbPath 或 -SearchRoot 指定。"
    }

    $latest = $found | Sort-Object -Property LastWriteTimeUtc -Descending | Select-Object -First 1
    return $latest.FullName
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "未找到 node 可执行文件，请确认已安装 Node.js（支持原生 node:sqlite）。"
}

$resolvedDb = Resolve-TargetMemoryDb -ExplicitPath $DbPath -CustomRoot $SearchRoot

$nodeScript = @'
import { DatabaseSync } from "node:sqlite";

const dbPath = process.env.YANFIELD_EVAL_DB_PATH || process.argv[2] || process.argv[1];
if (!dbPath || dbPath === "-") {
  console.error("Missing dbPath argument");
  process.exit(2);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 3000;");

  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)),
  );
  const hasTable = (name) => existingTables.has(name);

  // 1. 章节状态与 level='arc' 归档状态分布
  const chapterStates = { drafting: 0, dirty: 0, extracting: 0, pending_review: 0, verified: 0 };
  let totalChapters = 0;
  if (hasTable("chapters")) {
    for (const row of db.prepare("SELECT state, COUNT(*) AS cnt FROM chapters GROUP BY state").all()) {
      const k = String(row.state);
      const cnt = Number(row.cnt);
      chapterStates[k] = (chapterStates[k] ?? 0) + cnt;
      totalChapters += cnt;
    }
  }

  const arcSummaryStates = { draft: 0, verified: 0, stale: 0 };
  let totalArcSummaries = 0;
  if (hasTable("summaries")) {
    for (const row of db.prepare("SELECT status, COUNT(*) AS cnt FROM summaries WHERE level = 'arc' GROUP BY status").all()) {
      const k = String(row.status);
      const cnt = Number(row.cnt);
      arcSummaryStates[k] = (arcSummaryStates[k] ?? 0) + cnt;
      totalArcSummaries += cnt;
    }
  }

  // 2. 人工确认耗时 (extraction_runs.review_duration_ms)
  const percentile = (sorted, p) => {
    if (sorted.length === 0) return null;
    if (sorted.length === 1) return sorted[0];
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  };

  const runStatusCounts = { running: 0, succeeded: 0, failed: 0, superseded: 0 };
  let totalRuns = 0;
  let avgTokensIn = null;
  let avgTokensOut = null;
  let reviewDurationsMs = [];
  let reviewCoveredChapters = 0;
  let runDanglingErrorCount = 0;

  if (hasTable("extraction_runs")) {
    for (const row of db.prepare("SELECT status, COUNT(*) AS cnt FROM extraction_runs GROUP BY status").all()) {
      const k = String(row.status);
      const cnt = Number(row.cnt);
      runStatusCounts[k] = (runStatusCounts[k] ?? 0) + cnt;
      totalRuns += cnt;
    }
    const tokRow = db
      .prepare("SELECT AVG(tokens_in) AS avg_in, AVG(tokens_out) AS avg_out FROM extraction_runs WHERE tokens_in IS NOT NULL OR tokens_out IS NOT NULL")
      .get();
    if (tokRow && tokRow.avg_in !== null && tokRow.avg_in !== undefined) avgTokensIn = Math.round(Number(tokRow.avg_in));
    if (tokRow && tokRow.avg_out !== null && tokRow.avg_out !== undefined) avgTokensOut = Math.round(Number(tokRow.avg_out));

    const durRows = db
      .prepare("SELECT chapter_id, review_duration_ms FROM extraction_runs WHERE review_duration_ms IS NOT NULL AND review_duration_ms >= 0 ORDER BY review_duration_ms ASC")
      .all();
    reviewDurationsMs = durRows.map((r) => Number(r.review_duration_ms));
    reviewCoveredChapters = new Set(durRows.map((r) => String(r.chapter_id))).size;

    const errRows = db
      .prepare("SELECT error FROM extraction_runs WHERE error IS NOT NULL")
      .all();
    for (const r of errRows) {
      const msg = String(r.error);
      if (/DANGLING_REFERENCE|DANGLING_DEPENDENCY|dangling_reference/i.test(msg)) {
        runDanglingErrorCount += 1;
      }
    }
  }

  const p50Ms = percentile(reviewDurationsMs, 0.5);
  const p90Ms = percentile(reviewDurationsMs, 0.9);
  const avgMs = reviewDurationsMs.length > 0
    ? reviewDurationsMs.reduce((a, b) => a + b, 0) / reviewDurationsMs.length
    : null;
  const minMs = reviewDurationsMs.length > 0 ? reviewDurationsMs[0] : null;
  const maxMs = reviewDurationsMs.length > 0 ? reviewDurationsMs[reviewDurationsMs.length - 1] : null;

  let reviewVerdict = "NO_DATA";
  let reviewVerdictLabel = "暂无审阅耗时样本";
  if (p50Ms !== null) {
    const p50Min = p50Ms / 60000;
    if (reviewCoveredChapters >= 5 && p50Min > 8) {
      reviewVerdict = "STOP_LOSS_ALERT";
      reviewVerdictLabel = "触发停损预警（覆盖>=5章且P50>8min）";
    } else if (p50Min > 5) {
      reviewVerdict = "DEGRADE_RECOMMENDED";
      reviewVerdictLabel = "建议退让（P50>5min）";
    } else if (p50Min > 3) {
      reviewVerdict = "OPTIMIZE";
      reviewVerdictLabel = "需优化（3-5min）";
    } else {
      reviewVerdict = "PASS";
      reviewVerdictLabel = "通过（<=3min）";
    }
  }

  // 3. 提取质量与 R8 定位统计 (chapter_diffs.raw_llm_output_json)
  let r8QuoteNotFound = 0;
  let evidenceAmbiguous = 0;
  let r9UnregisteredSummaryTerms = 0;
  let danglingReferenceWarnings = runDanglingErrorCount;
  let keptProposalItems = 0;
  let inspectedDiffCount = 0;

  if (hasTable("chapter_diffs")) {
    const diffRows = db
      .prepare("SELECT raw_llm_output_json FROM chapter_diffs WHERE raw_llm_output_json IS NOT NULL")
      .all();
    inspectedDiffCount = diffRows.length;
    for (const row of diffRows) {
      let parsed = null;
      try {
        parsed = JSON.parse(String(row.raw_llm_output_json));
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;

      if (Array.isArray(parsed.entity_ops)) keptProposalItems += parsed.entity_ops.length;
      if (Array.isArray(parsed.new_facts)) keptProposalItems += parsed.new_facts.length;
      if (Array.isArray(parsed.knowledge_edges)) keptProposalItems += parsed.knowledge_edges.length;
      if (Array.isArray(parsed.hook_ops)) keptProposalItems += parsed.hook_ops.length;

      const warnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
      for (const w of warnings) {
        const text = String(w);
        if (text.includes("R8_QUOTE_NOT_FOUND")) r8QuoteNotFound += 1;
        if (text.includes("EVIDENCE_AMBIGUOUS")) evidenceAmbiguous += 1;
        if (text.includes("R9_UNREGISTERED_SUMMARY_TERMS") || text.includes("UNREGISTERED_TERMS")) {
          r9UnregisteredSummaryTerms += 1;
        }
        if (/dangling_reference|DANGLING_REFERENCE|DANGLING_DEPENDENCY|\u60ac\u7a7a|\u65e0\u6548\u5f15\u7528/i.test(text)) {
          danglingReferenceWarnings += 1;
        }
      }
    }
  }

  const r8Denominator = r8QuoteNotFound + keptProposalItems;
  const r8RejectRate = r8Denominator > 0 ? r8QuoteNotFound / r8Denominator : null;
  let r8Verdict = "NO_DATA";
  let r8VerdictLabel = "暂无提取样本";
  if (r8RejectRate !== null) {
    if (r8RejectRate <= 0.2) {
      r8Verdict = "PASS";
      r8VerdictLabel = "通过（<=20%）";
    } else {
      r8Verdict = "FAIL";
      r8VerdictLabel = "超标（>20%）";
    }
  }

  // 4. 冲突队列与第 1-10 章 vs 第 11-20 章场均冲突趋势
  let totalConflicts = 0;
  let openConflicts = 0;
  const conflictTypeCounts = {};
  const backlogThreshold = 5;
  let c1_10 = 0;
  let c11_20 = 0;
  let ch1_10 = 0;
  let ch11_20 = 0;

  if (hasTable("chapters")) {
    const bandRow = db
      .prepare(`
        SELECT
          SUM(CASE WHEN seq_order BETWEEN 1 AND 10 THEN 1 ELSE 0 END) AS ch_1_10,
          SUM(CASE WHEN seq_order BETWEEN 11 AND 20 THEN 1 ELSE 0 END) AS ch_11_20
        FROM chapters
      `)
      .get();
    ch1_10 = Number(bandRow?.ch_1_10 ?? 0);
    ch11_20 = Number(bandRow?.ch_11_20 ?? 0);
  }

  if (hasTable("conflict_queue")) {
    const summaryRow = db
      .prepare(`
        SELECT
          COUNT(*) AS total_cnt,
          SUM(CASE WHEN resolution = 'open' THEN 1 ELSE 0 END) AS open_cnt
        FROM conflict_queue
      `)
      .get();
    totalConflicts = Number(summaryRow?.total_cnt ?? 0);
    openConflicts = Number(summaryRow?.open_cnt ?? 0);

    for (const row of db.prepare("SELECT conflict_type, COUNT(*) AS cnt FROM conflict_queue GROUP BY conflict_type ORDER BY cnt DESC").all()) {
      conflictTypeCounts[String(row.conflict_type)] = Number(row.cnt);
    }

    if (hasTable("chapters")) {
      const trendRow = db
        .prepare(`
          SELECT
            SUM(CASE WHEN c.seq_order BETWEEN 1 AND 10 THEN 1 ELSE 0 END) AS conf_1_10,
            SUM(CASE WHEN c.seq_order BETWEEN 11 AND 20 THEN 1 ELSE 0 END) AS conf_11_20
          FROM conflict_queue q
          JOIN chapters c ON c.id = q.chapter_id
        `)
        .get();
      c1_10 = Number(trendRow?.conf_1_10 ?? 0);
      c11_20 = Number(trendRow?.conf_11_20 ?? 0);
    }
  }

  const rate1_10 = ch1_10 > 0 ? c1_10 / ch1_10 : null;
  const rate11_20 = ch11_20 > 0 ? c11_20 / ch11_20 : null;
  let trendRatio = null;
  let trendVerdict = "INSUFFICIENT_CHAPTERS";
  let trendVerdictLabel = "章节不足（需同时覆盖第1-10章与第11-20章）";
  if (rate1_10 !== null && rate11_20 !== null) {
    if (rate1_10 === 0) {
      trendRatio = rate11_20 === 0 ? 1.0 : Number.POSITIVE_INFINITY;
    } else {
      trendRatio = rate11_20 / rate1_10;
    }
    if (trendRatio <= 1.5) {
      trendVerdict = "PASS";
      trendVerdictLabel = "通过（<=1.5x）";
    } else {
      trendVerdict = "FAIL";
      trendVerdictLabel = "恶化超标（>1.5x）";
    }
  }

  const report = {
    dbPath,
    generatedAt: new Date().toISOString(),
    chapters: {
      total: totalChapters,
      byState: chapterStates,
      arcSummaries: {
        total: totalArcSummaries,
        byStatus: arcSummaryStates,
      },
    },
    reviewTelemetry: {
      sampleCount: reviewDurationsMs.length,
      coveredChapters: reviewCoveredChapters,
      p50Ms: p50Ms === null ? null : Math.round(p50Ms),
      p90Ms: p90Ms === null ? null : Math.round(p90Ms),
      avgMs: avgMs === null ? null : Math.round(avgMs),
      minMs: minMs === null ? null : Math.round(minMs),
      maxMs: maxMs === null ? null : Math.round(maxMs),
      verdict: reviewVerdict,
      verdictLabel: reviewVerdictLabel,
    },
    extractionQuality: {
      totalRuns,
      runsByStatus: runStatusCounts,
      avgTokensIn,
      avgTokensOut,
      inspectedDiffCount,
      keptProposalItems,
      r8QuoteNotFound,
      evidenceAmbiguous,
      r9UnregisteredSummaryTerms,
      danglingReferenceWarnings,
      estimatedR8RejectRate: r8RejectRate === null ? null : Number(r8RejectRate.toFixed(4)),
      verdict: r8Verdict,
      verdictLabel: r8VerdictLabel,
    },
    conflicts: {
      total: totalConflicts,
      open: openConflicts,
      backlogThreshold,
      backlogGateTriggered: openConflicts > backlogThreshold,
      byType: conflictTypeCounts,
      trend: {
        chapters1To10: ch1_10,
        conflicts1To10: c1_10,
        avgPerChapter1To10: rate1_10 === null ? null : Number(rate1_10.toFixed(4)),
        chapters11To20: ch11_20,
        conflicts11To20: c11_20,
        avgPerChapter11To20: rate11_20 === null ? null : Number(rate11_20.toFixed(4)),
        ratio11To20Over1To10:
          trendRatio === null
            ? null
            : Number.isFinite(trendRatio)
              ? Number(trendRatio.toFixed(3))
              : "Infinity",
        verdict: trendVerdict,
        verdictLabel: trendVerdictLabel,
      },
    },
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  db.close();
}
'@

$prevEvalDbPath = $env:YANFIELD_EVAL_DB_PATH
$env:YANFIELD_EVAL_DB_PATH = $resolvedDb
try {
    $rawJson = $nodeScript | & $nodeCmd.Source --input-type=module -
    $nodeExit = $LASTEXITCODE
} finally {
    if ($null -eq $prevEvalDbPath) {
        Remove-Item Env:YANFIELD_EVAL_DB_PATH -ErrorAction SilentlyContinue
    } else {
        $env:YANFIELD_EVAL_DB_PATH = $prevEvalDbPath
    }
}
if ($nodeExit -ne 0) {
    throw "只读查询执行失败（Node exit code: $nodeExit）"
}

$jsonText = ($rawJson -join "`n").Trim()
if ($Json) {
    Write-Output $jsonText
    exit 0
}

$data = $jsonText | ConvertFrom-Json

function Format-Duration([object]$ms) {
    if ($null -eq $ms) { return "N/A" }
    $sec = [double]$ms / 1000.0
    if ($sec -lt 60) { return ("{0:N1}s ({1}ms)" -f $sec, $ms) }
    $min = $sec / 60.0
    return ("{0:N2}min ({1:N0}s)" -f $min, $sec)
}

function Format-Percent([object]$rate) {
    if ($null -eq $rate) { return "N/A" }
    return ("{0:N2}%" -f ([double]$rate * 100.0))
}

Write-Output "=================================================================="
Write-Output " 砚田 Yanfield 记忆引擎 V4.2 只读实战观测报告"
Write-Output "=================================================================="
Write-Output (" 目标库路径 : {0}" -f $data.dbPath)
Write-Output (" 生成时间   : {0}" -f $data.generatedAt)
Write-Output ""
Write-Output "[1] 章节与单元归档状态"
Write-Output ("  章节总数 : {0} (drafting={1}, dirty={2}, extracting={3}, pending_review={4}, verified={5})" -f `
    $data.chapters.total, `
    $data.chapters.byState.drafting, `
    $data.chapters.byState.dirty, `
    $data.chapters.byState.extracting, `
    $data.chapters.byState.pending_review, `
    $data.chapters.byState.verified)
Write-Output ("  Arc 归档 : {0} (draft={1}, verified={2}, stale={3})" -f `
    $data.chapters.arcSummaries.total, `
    $data.chapters.arcSummaries.byStatus.draft, `
    $data.chapters.arcSummaries.byStatus.verified, `
    $data.chapters.arcSummaries.byStatus.stale)
Write-Output ""
Write-Output "[2] 人工确认耗时 (extraction_runs.review_duration_ms)"
Write-Output ("  样本数 / 覆盖章数 : {0} / {1}" -f $data.reviewTelemetry.sampleCount, $data.reviewTelemetry.coveredChapters)
Write-Output ("  P50 (中位数)      : {0}" -f (Format-Duration $data.reviewTelemetry.p50Ms))
Write-Output ("  P90               : {0}" -f (Format-Duration $data.reviewTelemetry.p90Ms))
Write-Output ("  均值 / 最小 / 最大: {0} / {1} / {2}" -f `
    (Format-Duration $data.reviewTelemetry.avgMs), `
    (Format-Duration $data.reviewTelemetry.minMs), `
    (Format-Duration $data.reviewTelemetry.maxMs))
Write-Output ("  V4.2 判定         : [{0}] {1}" -f $data.reviewTelemetry.verdict, $data.reviewTelemetry.verdictLabel)
Write-Output ""
Write-Output "[3] 提取质量与 R8 证据定位"
Write-Output ("  运行状态计数      : total={0} (running={1}, succeeded={2}, failed={3}, superseded={4})" -f `
    $data.extractionQuality.totalRuns, `
    $data.extractionQuality.runsByStatus.running, `
    $data.extractionQuality.runsByStatus.succeeded, `
    $data.extractionQuality.runsByStatus.failed, `
    $data.extractionQuality.runsByStatus.superseded)
$avgInText = if ($null -eq $data.extractionQuality.avgTokensIn) { "N/A" } else { [string]$data.extractionQuality.avgTokensIn }
$avgOutText = if ($null -eq $data.extractionQuality.avgTokensOut) { "N/A" } else { [string]$data.extractionQuality.avgTokensOut }
Write-Output ("  平均 Token 消耗   : tokens_in={0}, tokens_out={1}" -f $avgInText, $avgOutText)
Write-Output ("  告警计数          : R8_QUOTE_NOT_FOUND={0}, EVIDENCE_AMBIGUOUS={1}, R9_UNREGISTERED_SUMMARY_TERMS={2}, dangling_reference={3}" -f `
    $data.extractionQuality.r8QuoteNotFound, `
    $data.extractionQuality.evidenceAmbiguous, `
    $data.extractionQuality.r9UnregisteredSummaryTerms, `
    $data.extractionQuality.danglingReferenceWarnings)
Write-Output ("  估算 R8 拒收率    : {0} (分子={1}, 保留提案条目={2})" -f `
    (Format-Percent $data.extractionQuality.estimatedR8RejectRate), `
    $data.extractionQuality.r8QuoteNotFound, `
    $data.extractionQuality.keptProposalItems)
Write-Output ("  V4.2 判定         : [{0}] {1}" -f $data.extractionQuality.verdict, $data.extractionQuality.verdictLabel)
Write-Output ""
Write-Output "[4] 冲突队列与趋势 (1-10 章 vs 11-20 章)"
$gateText = if ($data.conflicts.backlogGateTriggered) { "已触发阻断 (>5)" } else { "未触发 (<=5)" }
Write-Output ("  冲突总数 / 未决数 : {0} / {1}  | 积压门禁: {2}" -f $data.conflicts.total, $data.conflicts.open, $gateText)
$typeProps = @($data.conflicts.byType.PSObject.Properties)
if ($typeProps.Count -gt 0) {
    $pairs = $typeProps | ForEach-Object { "{0}={1}" -f $_.Name, $_.Value }
    Write-Output ("  按类型分布        : {0}" -f ($pairs -join ", "))
} else {
    Write-Output "  按类型分布        : (无冲突记录)"
}
$r1Text = if ($null -eq $data.conflicts.trend.avgPerChapter1To10) { "N/A" } else { ("{0:N2}/章" -f [double]$data.conflicts.trend.avgPerChapter1To10) }
$r2Text = if ($null -eq $data.conflicts.trend.avgPerChapter11To20) { "N/A" } else { ("{0:N2}/章" -f [double]$data.conflicts.trend.avgPerChapter11To20) }
$ratioText = if ($null -eq $data.conflicts.trend.ratio11To20Over1To10) { "N/A" } else { ("{0}x" -f $data.conflicts.trend.ratio11To20Over1To10) }
Write-Output ("  第 1-10 章场均    : {0} ({1} 冲突 / {2} 章)" -f $r1Text, $data.conflicts.trend.conflicts1To10, $data.conflicts.trend.chapters1To10)
Write-Output ("  第 11-20 章场均   : {0} ({1} 冲突 / {2} 章)" -f $r2Text, $data.conflicts.trend.conflicts11To20, $data.conflicts.trend.chapters11To20)
Write-Output ("  趋势比值          : {0}  | V4.2 判定: [{1}] {2}" -f $ratioText, $data.conflicts.trend.verdict, $data.conflicts.trend.verdictLabel)
Write-Output "=================================================================="
