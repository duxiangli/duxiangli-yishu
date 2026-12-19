"use client";

import { navigateAfterSaving, useEditorSaveGuard } from "@/lib/editor/navigation";
import { ImportDialog } from "@/components/import/ImportDialog";
import type { NovelListResponse } from "@/components/library/types";
import { downloadNovelExport } from "@/components/library/utils";
import { formatWords } from "@/lib/ui/cn";
import { isStandaloneApp, isDesktopApp, getDesktopBridge, type DesktopBridgeInfo } from "@/lib/app-mode";
import { notifyDataChanged, apiPost, useApi } from "@/lib/client/api";
import {
  Upload, TriangleAlert, RefreshCw, HardDriveDownload, FolderOpen, FileText, Download, Copy,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Skeleton, ConfirmDialog, Card, Button, Badge, useToast } from "@/components/ui/kit";
import type { Translate } from "@/lib/i18n";
import { useT } from "@/lib/i18n";
import type { SystemInfo, Novel } from "@/lib/types";
import { BackupSection } from "./BackupSection";
import { BackupScheduleSection } from "./BackupScheduleSection";
import { RecoverySection } from "./RecoverySection";

type ToastPush = ReturnType<typeof useToast>["toast"];
type SaveGuard = ReturnType<typeof useEditorSaveGuard>;

/** 密钥存放方式 → 对应说明（键即 i18n 文案）。 */
const STORAGE_NOTES: Readonly<Record<string, string>> = {
  os_keychain: "API Key 由操作系统凭据保险箱加密，独立存放在 secrets.enc.json，不进入书稿数据库。",
  env_master_key: "API Key 使用 YANFIELD_SECRET_KEY 派生的主密钥加密，独立存放在 secrets.enc.json，不进入书稿数据库。",
  host_env: "当前模型服务使用环境变量托管密钥，未写入本地数据库。",
  local_master: "API Key 使用本地独立主密钥文件（AES-256-GCM）加密，独立存放在 secrets.enc.json，不进入书稿数据库；主密钥与密文同目录，无法防止整个数据目录被整体拷走。",
};

function StorageDisclosure({ tr, system }: { tr: Translate; system: SystemInfo | undefined }) {
  if (!system) return null;
  const note = STORAGE_NOTES[system.secretStorageMode ?? ""] ?? STORAGE_NOTES.local_master;
  return <>{tr(note)}</>;
}

function PortableToggle({ toast, tr }: { toast: ToastPush; tr: Translate }) {
  const [bridgeInfo, setBridgeInfo] = useState<DesktopBridgeInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!isDesktopApp()) return;
    void getDesktopBridge()
      ?.getInfo()
      .then(setBridgeInfo)
      .catch(() => undefined);
  }, []);

  if (!isDesktopApp()) return null;
  const onPortable = Boolean(bridgeInfo?.portable);
  const actionText = onPortable ? tr("退出便携模式") : tr("启用便携模式");

  const flipMode = async () => {
    const bridge = getDesktopBridge();
    if (!bridge || !bridgeInfo) return;
    setBusy(true);
    try {
      const outcome = await bridge.setPortable(!bridgeInfo.portable);
      if (!outcome.ok) throw new Error(outcome.error || tr("切换便携模式失败"));
      setConfirming(false);
      if (outcome.restarting) toast({ title: tr("即将重启"), tone: "success" });
    } catch (cause) {
      toast({
        tone: "error",
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        title: tr("切换便携模式失败"),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card className="p-4">
        <header className="flex items-center gap-1.5">
          <FolderOpen aria-hidden className="size-3.5 text-ink-3" />
          <h3 className="font-medium text-[13px] text-ink">{tr("便携模式")}</h3>
        </header>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("把数据库和图片资产放到程序旁的 data 文件夹，复制整个程序文件夹即可迁移书稿。API Key 仍绑定本机凭据库，不会随便携目录迁移。切换后会重启应用。")}
        </p>
        <p className="mt-1 text-[11px] text-ink-4">
          {onPortable ? tr("当前使用程序旁的便携数据目录。") : tr("当前使用系统用户数据目录。")}
        </p>
        <div className="mt-2.5">
          <Button
            size="sm"
            variant={onPortable ? "ghost" : "secondary"}
            loading={busy}
            disabled={!bridgeInfo || busy}
            onClick={() => setConfirming(true)}
          >
            {actionText}
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={confirming}
        title={actionText}
        confirmText={actionText}
        loading={busy}
        description={
          onPortable
            ? tr("退出后恢复使用系统用户数据目录；便携文件夹里的数据会保留。")
            : tr("启用后会将当前数据库和图片资产复制到程序旁的 data 文件夹（原有数据保留）；模型 API Key 不会迁移，请在切换后重新填写，或通过上方带密钥的加密备份导入。")
        }
        onConfirm={() => void flipMode()}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
      />
    </>
  );
}

function ExportList({ novels, loading, tr, onOpen, onExport }: {
  novels: NovelListResponse["items"];
  loading: boolean;
  tr: Translate;
  onOpen: (id: string) => void;
  onExport: (ids: string[], format: "md" | "txt") => void;
}) {
  const empty = loading && novels.length === 0 ? (
    <div className="mt-3 space-y-2">
      <Skeleton className="w-full h-10" />
      <Skeleton className="w-full h-10" />
    </div>
  ) : novels.length === 0 ? (
    <p className="mt-3 rounded-2xl border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-4">
      {tr("还没有可导出的作品。")}
    </p>
  ) : (
    <ul className="mt-2.5 divide-y divide-line/70">
      {novels.map((novel) => {
        const wordLabel = tr("{words} 字", { words: formatWords(novel.wordCount ?? 0) });
        const genreText = tr(novel.genre);
        return (
          <li key={novel.id} className="flex items-center gap-2.5 py-2.5">
            <FileText aria-hidden className="size-3.5 shrink-0 text-ink-4" />
            <Link
              href={`/novel/${novel.id}`}
              className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2 hover:text-accent"
              onNavigate={(event) => {
                event.preventDefault();
                onOpen(novel.id);
              }}
            >
              {novel.title}
            </Link>
            <Badge tone="default">{genreText}</Badge>
            <span className="hidden shrink-0 font-mono text-[10.5px] text-ink-3 @min-[640px]/settings:inline">
              {wordLabel}
            </span>
            <div className="flex shrink-0 gap-1">
              {(["md", "txt"] as const).map((fmt) => (
                <Button key={fmt} size="sm" variant="ghost" onClick={() => onExport([novel.id], fmt)}>
                  {fmt.toUpperCase()}
                </Button>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );

  const countLabel = tr("{count} 部作品", { count: novels.length });
  return (
    <Card className="p-4">
      <header className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-medium text-[13px] text-ink-2">
          <Download aria-hidden className="size-3.5 text-ink-3" />
          {tr("导出作品")}
        </h3>
        <span className="shrink-0 text-[11px] text-ink-3">{countLabel}</span>
      </header>
      {empty}
    </Card>
  );
}

function SampleDanger({ tr, toast, guard, afterCreated }: {
  tr: Translate;
  toast: ToastPush;
  guard: SaveGuard;
  afterCreated: () => void;
}) {
  const nav = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const createSample = async () => {
    setBusy(true);
    try {
      await guard.flush();
      const created = await apiPost<Novel>("/api/demo", {});
      notifyDataChanged("novels");
      afterCreated();
      toast({ tone: "success", description: tr("《更漏亭》可以直接打开试写。"), title: tr("示例作品已生成") });
      setConfirming(false);
      nav.push(`/novel/${created.id}`);
    } catch (cause) {
      toast({
        tone: "error",
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        title: tr("生成失败"),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card className="p-4 border-danger/25">
        <header className="flex items-center gap-1.5">
          <TriangleAlert aria-hidden className="size-3.5 text-danger" />
          <h3 className="font-medium text-[13px] text-danger">{tr("危险区")}</h3>
        </header>
        <p className="mt-2 text-[11.5px] leading-5 text-ink-4">
          {tr("重建示例作品《更漏亭》：新增一部演示作品与章节，不动你已有的内容。")}
        </p>
        <div className="mt-2.5 flex gap-2 flex-wrap">
          <Button
            icon={<RefreshCw className="size-3.5" />}
            onClick={() => setConfirming(true)}
            size="sm"
            variant="danger"
          >
            {tr("重新生成示例作品")}
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={confirming}
        title={tr("重新生成示例作品")}
        description={tr("将新建一部示例作品《更漏亭》，不改动现有作品。")}
        confirmText={tr("生成示例")}
        loading={busy}
        onConfirm={() => void createSample()}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
      />
    </>
  );
}

export function DataSection({ saveSettings: persistSettings }: { saveSettings: () => Promise<void> }) {
  const tr = useT();
  const nav = useRouter();
  const { toast } = useToast();
  const guard = useEditorSaveGuard();
  const novelFeed = useApi<NovelListResponse>("/api/novels");
  const systemFeed = useApi<SystemInfo>("/api/system");
  const [openingDir, setOpeningDir] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const novels = novelFeed.data?.items ?? [];
  const system = systemFeed.data;

  const openNovel = (novelId: string) => {
    void navigateAfterSaving(guard.flush, () => nav.push(`/novel/${novelId}`)).catch((cause) => {
      toast({
        tone: "error",
        description: cause instanceof Error ? cause.message : tr("请检查当前章节的保存状态。"),
        title: tr("无法打开作品"),
      });
    });
  };

  const exportNovels = async (ids: string[], format: "md" | "txt") => {
    try {
      await guard.flush();
      for (const id of ids) downloadNovelExport(id, { format, scope: "book" });
    } catch (cause) {
      toast({
        tone: "error",
        description: cause instanceof Error ? cause.message : tr("请检查当前章节的保存状态。"),
        title: tr("无法导出作品"),
      });
    }
  };

  const copyDbPath = async () => {
    const dbPath = system?.dbPath;
    if (!dbPath) return;
    try {
      await navigator.clipboard.writeText(dbPath);
      toast({ tone: "success", description: tr("复制路径本身不会备份数据。"), title: tr("已复制数据库路径") });
    } catch {
      toast({ tone: "error", description: dbPath, title: tr("复制失败") });
    }
  };

  const revealDataDir = async () => {
    setOpeningDir(true);
    try {
      const openPayload = { action: "open-data-dir" };
      await apiPost("/api/system", openPayload);
    } catch (cause) {
      toast({
        tone: "error",
        description: cause instanceof Error ? cause.message : system?.dataDir,
        title: tr("无法打开文件夹"),
      });
    } finally {
      setOpeningDir(false);
    }
  };

  const customLocation = system?.customDbPath ? tr("（自定义位置）") : "";
  const dbPathText = system?.dbPath ?? (systemFeed.error ? tr("读不到数据库位置") : tr("读取中…"));

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h2 className="font-serif text-[19px] text-ink">{tr("数据")}</h2>
        <p className="text-[12px] leading-6 text-ink-3">
          {tr("书稿保存在本机：")}
          {tr("可以整库备份、导出 Markdown，也可导入已有书稿。")}
        </p>
      </header>

      <BackupSection novels={novels} saveSettings={persistSettings} refresh={() => void novelFeed.refresh()} />
      {isStandaloneApp() ? <BackupScheduleSection /> : null}
      <RecoverySection
        prepare={async () => {
          await guard.flush();
          await persistSettings();
        }}
      />

      <PortableToggle toast={toast} tr={tr} />

      <Card className="p-4 shadow-xs">
        <header className="flex items-center gap-1.5">
          <HardDriveDownload aria-hidden className="size-3.5 text-ink-3" />
          <h3 className="font-medium text-[12.5px] text-ink">{tr("本地备份")}</h3>
        </header>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("全部书稿和设置保存在下面这个数据库文件里{location}；", { location: customLocation })}
          {tr("API Key 不进入这个数据库。")}
        </p>
        <p
          data-testid="db-path"
          className="mt-1.5 break-all rounded-lg bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-ink"
        >
          {dbPathText}
        </p>
        <p className="text-[12px] leading-6 text-ink-3 mt-1.5">
          {tr("备份时先停服，再复制整个文件夹（含可能存在的 -wal / -shm 文件）；")}
          {tr("运行中请使用 SQLite 在线备份，不要直接复制文件。")}{" "}
          <StorageDisclosure tr={tr} system={system} />
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen className="size-3.5" />}
            disabled={!system || openingDir}
            onClick={() => void revealDataDir()}
          >
            {tr("打开所在文件夹")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Copy className="size-3.5" />}
            disabled={!system}
            onClick={() => void copyDbPath()}
          >
            {tr("复制路径")}
          </Button>
          <Button
            icon={<RefreshCw className="size-3.5" />}
            onClick={() => void exportNovels(novels.map((novel) => novel.id), "md")}
            disabled={novels.length === 0}
            size="sm"
            variant="ghost"
          >
            {tr("导出全部作品（Markdown）")}
          </Button>
        </div>
      </Card>

      <ExportList
        novels={novels}
        loading={Boolean(novelFeed.loading)}
        tr={tr}
        onOpen={openNovel}
        onExport={(ids, format) => void exportNovels(ids, format)}
      />

      <Card className="p-4 shadow-xs">
        <header className="flex items-center gap-1.5">
          <Upload aria-hidden className="size-3.5 text-ink-3" />
          <h3 className="font-medium text-[12.5px] text-ink">{tr("导入书稿")}</h3>
        </header>
        <p className="text-[11.5px] leading-5 text-ink-3 mt-1.5">
          {tr("支持 TXT、Markdown、ZIP、GZ、EPUB、DOCX；")}
          {tr("先预览并勾选章节，再新建作品或追加到已有卷。")}
        </p>
        <div className="mt-2.5">
          <Button
            size="sm"
            variant="secondary"
            icon={<Upload className="size-3.5" />}
            data-yf-import-entry="settings"
            onClick={() => setImportOpen(true)}
          >
            {tr("导入书稿")}
          </Button>
        </div>
      </Card>

      <SampleDanger tr={tr} toast={toast} guard={guard} afterCreated={() => void novelFeed.refresh()} />

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        defaultTargetMode="existing"
        onImported={(result) => {
          setImportOpen(false);
          void novelFeed.refresh();
          nav.push(`/novel/${result.novelId}`);
        }}
      />
    </div>
  );
}
