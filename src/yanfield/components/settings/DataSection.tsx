"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, Download, FileText, FolderOpen, HardDriveDownload, RefreshCw, TriangleAlert, Upload } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, Skeleton, useToast } from "@/components/ui/kit";
import { apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { useT, type Translate } from "@/lib/i18n";
import type { Novel, SystemInfo } from "@/lib/types";
import { formatWords } from "@/lib/ui/cn";
import { downloadNovelExport } from "@/components/library/utils";
import type { NovelListResponse } from "@/components/library/types";
import { ImportDialog } from "@/components/import/ImportDialog";
import { navigateAfterSaving, useEditorSaveGuard } from "@/lib/editor/navigation";
import { getDesktopBridge, isDesktopApp, isStandaloneApp, type DesktopBridgeInfo } from "@/lib/app-mode";
import { BackupSection } from "./BackupSection";
import { BackupScheduleSection } from "./BackupScheduleSection";
import { RecoverySection } from "./RecoverySection";

function StorageDisclosure({ tr, system }: { tr: Translate; system: SystemInfo | undefined }) {
  if (!system) return null;
  const mode = system.secretStorageMode;
  const text = mode === "os_keychain" ? tr("API Key 由操作系统凭据保险箱加密，独立存放在 secrets.enc.json，不进入书稿数据库。")
    : mode === "env_master_key" ? tr("API Key 使用 YANFIELD_SECRET_KEY 派生的主密钥加密，独立存放在 secrets.enc.json，不进入书稿数据库。")
      : mode === "host_env" ? tr("当前模型服务使用环境变量托管密钥，未写入本地数据库。")
        : tr("API Key 使用本地独立主密钥文件（AES-256-GCM）加密，独立存放在 secrets.enc.json，不进入书稿数据库；主密钥与密文同目录，无法防止整个数据目录被整体拷走。");
  return <>{text}</>;
}

function PortableBlock({ toast, tr }: { toast: ReturnType<typeof useToast>["toast"]; tr: Translate }) {
  const [info, setInfo] = React.useState<DesktopBridgeInfo | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [ask, setAsk] = React.useState(false);
  React.useEffect(() => {
    if (!isDesktopApp()) return;
    void getDesktopBridge()?.getInfo().then(setInfo).catch(() => undefined);
  }, []);
  if (!isDesktopApp()) return null;
  const portable = Boolean(info?.portable);
  const flip = async () => {
    const bridge = getDesktopBridge();
    if (!bridge || !info) return;
    setBusy(true);
    try {
      const result = await bridge.setPortable(!info.portable);
      if (!result.ok) throw new Error(result.error || tr("切换便携模式失败"));
      setAsk(false);
      if (result.restarting) toast({ title: tr("即将重启"), tone: "success" });
    } catch (error) {
      toast({ title: tr("切换便携模式失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const actionLabel = portable ? tr("退出便携模式") : tr("启用便携模式");
  return (
    <>
      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><FolderOpen className="size-3.5 text-ink-3" aria-hidden />{tr("便携模式")}</h3>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">{tr("把数据库和图片资产放到程序旁的 data 文件夹，复制整个程序文件夹即可迁移书稿。API Key 仍绑定本机凭据库，不会随便携目录迁移。切换后会重启应用。")}</p>
        <p className="mt-1 text-[11px] text-ink-3">{portable ? tr("当前使用程序旁的便携数据目录。") : tr("当前使用系统用户数据目录。")}</p>
        <div className="mt-2.5"><Button variant={portable ? "ghost" : "secondary"} size="sm" loading={busy} disabled={!info || busy} onClick={() => setAsk(true)}>{actionLabel}</Button></div>
      </Card>
      <ConfirmDialog
        open={ask} title={actionLabel} confirmText={actionLabel} loading={busy}
        description={portable ? tr("退出后恢复使用系统用户数据目录；便携文件夹里的数据会保留。") : tr("启用后会将当前数据库和图片资产复制到程序旁的 data 文件夹（原有数据保留）；模型 API Key 不会迁移，请在切换后重新填写，或通过上方带密钥的加密备份导入。")}
        onConfirm={() => void flip()} onClose={() => { if (!busy) setAsk(false); }}
      />
    </>
  );
}

function ExportCards({ novels, loading, tr, onOpen, onExport }: {
  novels: NovelListResponse["items"]; loading: boolean; tr: Translate;
  onOpen: (id: string) => void; onExport: (ids: string[], format: "md" | "txt") => void;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Download className="size-3.5 text-ink-3" aria-hidden />{tr("导出作品")}</h3>
        <span className="text-[11px] text-ink-3">{tr("{count} 部作品", { count: novels.length })}</span>
      </div>
      {loading && novels.length === 0 ? (
        <div className="mt-3 space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : novels.length === 0 ? (
        <p className="mt-3 rounded-md border border-dashed border-line px-3 py-5 text-center text-[12px] text-ink-3">{tr("还没有作品可导出。")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {novels.map((novel) => (
            <li key={novel.id} className="flex items-center gap-3 py-2.5">
              <FileText className="size-3.5 shrink-0 text-ink-3" aria-hidden />
              <Link href={`/novel/${novel.id}`} onNavigate={(event) => { event.preventDefault(); onOpen(novel.id); }} className="min-w-0 flex-1 truncate text-[12.5px] text-ink hover:text-accent">{novel.title}</Link>
              <Badge tone="default">{tr(novel.genre)}</Badge>
              <span className="hidden shrink-0 font-mono text-[10.5px] text-ink-3 @min-[640px]/settings:inline">{tr("{words} 字", { words: formatWords(novel.wordCount ?? 0) })}</span>
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" size="sm" onClick={() => onExport([novel.id], "md")}>MD</Button>
                <Button variant="ghost" size="sm" onClick={() => onExport([novel.id], "txt")}>TXT</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DemoCard({ tr, toast, guard, afterCreated }: {
  tr: Translate; toast: ReturnType<typeof useToast>["toast"]; guard: ReturnType<typeof useEditorSaveGuard>; afterCreated: () => void;
}) {
  const router = useRouter();
  const [ask, setAsk] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const createDemo = async () => {
    setBusy(true);
    try {
      await guard.flush();
      const novel = await apiPost<Novel>("/api/demo", {});
      notifyDataChanged("novels");
      afterCreated();
      toast({ title: tr("示例作品已生成"), description: tr("《更漏亭》可以直接打开试写。"), tone: "success" });
      setAsk(false);
      router.push(`/novel/${novel.id}`);
    } catch (cause) {
      toast({ title: tr("生成失败"), description: cause instanceof Error ? cause.message : tr("请稍后再试"), tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Card className="border-danger/25 p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-danger"><TriangleAlert className="size-3.5" aria-hidden />{tr("危险区")}</h3>
        <p className="mt-1.5 text-[11.5px] leading-5 text-ink-3">{tr("重新生成示例作品《更漏亭》：会新增一部演示用的作品与章节，不会删除你已有的内容。")}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button variant="danger" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => setAsk(true)}>{tr("重新生成示例作品")}</Button>
        </div>
      </Card>
      <ConfirmDialog
        open={ask} title={tr("重新生成示例作品")} description={tr("会创建一部新的示例作品《更漏亭》，不影响现有作品。")}
        confirmText={tr("生成示例")} loading={busy} onConfirm={() => void createDemo()} onClose={() => setAsk(false)}
      />
    </>
  );
}

export function DataSection({ saveSettings }: { saveSettings: () => Promise<void> }) {
  const tr = useT();
  const router = useRouter();
  const { toast } = useToast();
  const guard = useEditorSaveGuard();
  const novelsApi = useApi<NovelListResponse>("/api/novels");
  const systemApi = useApi<SystemInfo>("/api/system");
  const [openingDir, setOpeningDir] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const novels = novelsApi.data?.items ?? [];
  const system = systemApi.data;

  const openNovel = (novelId: string) => {
    void navigateAfterSaving(guard.flush, () => router.push(`/novel/${novelId}`)).catch((cause) => {
      toast({ title: tr("无法打开作品"), description: cause instanceof Error ? cause.message : tr("请检查当前章节的保存状态。"), tone: "error" });
    });
  };

  const exportNovels = async (ids: string[], format: "md" | "txt") => {
    try {
      await guard.flush();
      ids.forEach((id) => downloadNovelExport(id, { format, scope: "book" }));
    } catch (cause) {
      toast({ title: tr("无法导出作品"), description: cause instanceof Error ? cause.message : tr("请检查当前章节的保存状态。"), tone: "error" });
    }
  };

  const copyDbPath = async () => {
    const path = system?.dbPath;
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      toast({ title: tr("已复制数据库路径"), description: tr("复制路径本身不会备份数据。"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), description: path, tone: "error" });
    }
  };

  const openDataDir = async () => {
    setOpeningDir(true);
    try {
      await apiPost("/api/system", { action: "open-data-dir" });
    } catch (cause) {
      toast({ title: tr("无法打开文件夹"), description: cause instanceof Error ? cause.message : system?.dataDir, tone: "error" });
    } finally {
      setOpeningDir(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("数据")}</h2>
        <p className="mt-1 text-[12px] leading-6 text-ink-3">{tr("书稿是本地文件：可以整库备份、导出 Markdown，也可以把已有的书稿导入进来。")}</p>
      </div>

      <BackupSection novels={novels} saveSettings={saveSettings} refresh={() => void novelsApi.refresh()} />
      {isStandaloneApp() ? <BackupScheduleSection /> : null}
      <RecoverySection prepare={async () => { await guard.flush(); await saveSettings(); }} />

      <PortableBlock toast={toast} tr={tr} />

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><HardDriveDownload className="size-3.5 text-ink-3" aria-hidden />{tr("本地备份")}</h3>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">{tr("全部书稿和设置保存在下面这个数据库文件里{location}；API Key 不进入这个数据库。", { location: system?.customDbPath ? tr("（自定义位置）") : "" })}</p>
        <p data-testid="db-path" className="mt-1.5 break-all rounded-sm bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-ink">
          {system?.dbPath ?? (systemApi.error ? tr("无法读取数据库位置") : tr("读取中…"))}
        </p>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("备份时先停服，再复制整个文件夹（含可能存在的 -wal / -shm 文件）；运行中请使用 SQLite 在线备份，不要直接复制文件。")}{" "}
          <StorageDisclosure tr={tr} system={system} />
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" icon={<FolderOpen className="size-3.5" />} disabled={!system || openingDir} onClick={() => void openDataDir()}>{tr("打开所在文件夹")}</Button>
          <Button variant="ghost" size="sm" icon={<Copy className="size-3.5" />} disabled={!system} onClick={() => void copyDbPath()}>{tr("复制路径")}</Button>
          <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} disabled={novels.length === 0} onClick={() => void exportNovels(novels.map((novel) => novel.id), "md")}>{tr("导出全部作品（Markdown）")}</Button>
        </div>
      </Card>

      <ExportCards novels={novels} loading={Boolean(novelsApi.loading)} tr={tr} onOpen={openNovel} onExport={(ids, format) => void exportNovels(ids, format)} />

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Upload className="size-3.5 text-ink-3" aria-hidden />{tr("导入书稿")}</h3>
        <p className="mt-1.5 text-[11.5px] leading-5 text-ink-3">{tr("支持 TXT、Markdown、ZIP、GZ、EPUB、DOCX；先预览并勾选章节，再新建作品或追加到已有卷。")}</p>
        <div className="mt-2.5"><Button variant="secondary" size="sm" icon={<Upload className="size-3.5" />} onClick={() => setImportOpen(true)} data-yf-import-entry="settings">{tr("导入书稿")}</Button></div>
      </Card>

      <DemoCard tr={tr} toast={toast} guard={guard} afterCreated={() => void novelsApi.refresh()} />

      <ImportDialog
        open={importOpen} onClose={() => setImportOpen(false)} defaultTargetMode="existing"
        onImported={(result) => { setImportOpen(false); void novelsApi.refresh(); router.push(`/novel/${result.novelId}`); }}
      />
    </div>
  );
}
