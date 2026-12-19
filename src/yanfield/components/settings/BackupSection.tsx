'use client';

import * as React from 'react';
import { ArchiveRestore, Clock3, Download, HardDriveDownload, History, LockKeyhole, Upload } from 'lucide-react';
import * as kit from '@/components/ui/kit';
import * as clientApi from '@/lib/client/api';
import * as i18n from '@/lib/i18n';
import type { Translate } from '@/lib/i18n';
import * as backupFormat from '@/lib/backup-format';
import type { BackupImportResult, BackupPreview } from '@/lib/backup-format';
import * as backupPrefs from '@/lib/backup-preferences';
import * as backupHandoff from '@/lib/backup-handoff';
import * as portal from '@/lib/ui/portal';
import * as nav from '@/lib/editor/navigation';
import * as hub from '@/lib/mobile/hub-connection';
import * as revision from '@/lib/client/workspace-revision';
import type { Novel } from '@/lib/types';

export interface BackupSectionProps {
  novels: Novel[];
  saveSettings: () => Promise<void>;
  refresh: () => void;
}

type ScopeKind = 'all' | 'books';
type SheetKind = 'export' | 'import' | null;
type JobKind = 'idle' | 'export' | 'preview' | 'copy' | 'restore';

interface PanelState {
  sheet: SheetKind;
  reach: ScopeKind;
  picked: string[];
  withKeys: boolean;
  passphrase: string;
  archive: File | null;
  inspection: BackupPreview | null;
  askRestore: boolean;
  job: JobKind;
  failure: string;
}

type PanelAction =
  | { type: 'open'; sheet: Exclude<SheetKind, null> }
  | { type: 'close' }
  | { type: 'range'; reach: ScopeKind }
  | { type: 'toggleBook'; id: string }
  | { type: 'setKeys'; value: boolean }
  | { type: 'setPassphrase'; value: string }
  | { type: 'pickArchive'; file: File | null }
  | { type: 'inspectionReady'; inspection: BackupPreview }
  | { type: 'askRestore'; open: boolean }
  | { type: 'start'; job: Exclude<JobKind, 'idle'> }
  | { type: 'fail'; message: string }
  | { type: 'finish' }
  | { type: 'done' };

const BLANK_PANEL: PanelState = {
  sheet: null,
  reach: 'all',
  picked: [],
  withKeys: false,
  passphrase: '',
  archive: null,
  inspection: null,
  askRestore: false,
  job: 'idle',
  failure: '',
};

function flipBook(current: string[], id: string): string[] {
  return current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
}

function panelReducer(panel: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case 'open':
      return { ...BLANK_PANEL, sheet: action.sheet };
    case 'close':
      return { ...panel, sheet: null, passphrase: '', archive: null, inspection: null, failure: '' };
    case 'range':
      return { ...panel, reach: action.reach, failure: '' };
    case 'toggleBook':
      return { ...panel, picked: flipBook(panel.picked, action.id) };
    case 'setKeys':
      return { ...panel, withKeys: action.value, passphrase: '', failure: '' };
    case 'setPassphrase':
      return { ...panel, passphrase: action.value, inspection: null, failure: '' };
    case 'pickArchive':
      return { ...panel, archive: action.file, inspection: null, picked: [], failure: '' };
    case 'inspectionReady':
      return { ...panel, inspection: action.inspection, picked: action.inspection.books.map((book) => book.id), job: 'idle' };
    case 'askRestore':
      return { ...panel, askRestore: action.open };
    case 'start':
      return { ...panel, job: action.job, failure: '' };
    case 'fail':
      return { ...panel, failure: action.message, job: 'idle', askRestore: false };
    case 'finish':
      return { ...panel, job: 'idle', askRestore: false };
    case 'done':
      return { ...BLANK_PANEL };
    default:
      return panel;
  }
}

const UiButton = kit.Button;
const UiDialog = kit.Dialog;
const UiInput = kit.Input;
const UiConfirm = kit.ConfirmDialog;
const UiCard = kit.Card;

const LIST_SHELL = 'scroll-thin max-h-56 divide-y divide-line overflow-y-auto rounded-2xl border border-line bg-surface';
const NOTE_BOX = 'rounded-lg border border-line bg-surface-2/50 px-3 py-2 text-xs leading-6 text-ink-2';
const FIELD_STACK = 'space-y-3';
const FOOTER_ROW = 'flex flex-wrap justify-end gap-2';

interface SelectableBook {
  id: string;
  title: string;
  detail?: React.ReactNode;
}

function BookPickerList({
  rows,
  picked,
  locked,
  onToggle,
}: {
  rows: SelectableBook[];
  picked: string[];
  locked: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <ul className={LIST_SHELL}>
      {rows.map((row) => (
        <li key={row.id}>
          <label className='cursor-pointer px-[0.875rem] py-3 flex gap-[0.625rem] items-start min-w-0'>
            <input
              type='checkbox'
              checked={picked.includes(row.id)}
              disabled={locked}
              onChange={() => onToggle(row.id)}
              className='accent-accent mt-0.5'
            />
            <span className='flex-1 min-w-0'>
              <span className='text-ink font-medium break-words block text-[0.8125rem]'>{row.title}</span>
              {row.detail ? <span className='block mt-0.5 leading-5 text-ink-3 text-[0.6875rem]'>{row.detail}</span> : null}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function SecretEntry({
  id,
  label,
  hint,
  value,
  autoComplete,
  minLength,
  maxLength,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  autoComplete: string;
  minLength?: number;
  maxLength: number;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  return (
    <UiInput
      id={id}
      type='password'
      autoComplete={autoComplete}
      minLength={minLength}
      maxLength={maxLength}
      disabled={disabled}
      label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      hint={hint}
    />
  );
}

function OverviewTile({ caption, value }: { caption: string; value: React.ReactNode }) {
  return (
    <div className='rounded-lg border border-line/70 bg-surface/90 px-3 py-2.5 shadow-[0_1px_2px_var(--ys-border)]'>
      <div className='text-[0.66rem] uppercase tracking-wide text-ink-3'>{caption}</div>
      <div className='mt-1 text-[0.78rem] font-medium text-ink'>{value}</div>
    </div>
  );
}

function SectionCard({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <section className='flex flex-col gap-[0.625rem] rounded-2xl border border-line bg-surface-2/45 p-3.5 transition-colors duration-150 hover:border-accent/30'>
      <div className='flex items-start gap-[0.625rem]'>
        <span className='grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft/80 text-accent'>{icon}</span>
        <div className='min-w-0 flex-1'>
          <h4 className='text-[0.78rem] font-semibold text-ink'>{title}</h4>
          <p className='mt-1 text-[0.72rem] leading-5 text-ink-2'>{body}</p>
        </div>
      </div>
    </section>
  );
}

function inspectionBookRows(books: BackupPreview['books'], t: Translate): SelectableBook[] {
  return books.map((entry) => {
    const chapters = t("{count} 章", { count: entry.chapters });
    const notes = t("{count} 项资料", { count: entry.notes });
    const talks = t("{count} 个对话", { count: entry.conversations });
    const pieces = [chapters, notes, talks];
    if (entry.existing) pieces.push(t("书架中已有这部作品"));
    return { id: entry.id, title: entry.title, detail: pieces.join(' · ') };
  });
}

function inspectionHeadline(data: BackupPreview, locale: string, t: Translate): string {
  const segments: string[] = [];
  segments.push(data.scope === 'all' ? t("整库备份") : t("作品备份"));
  segments.push(new Date(data.createdAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US'));
  segments.push(t("{count} 部作品", { count: data.books.length }));
  segments.push(
    data.schema === data.targetSchema
      ? t("Schema v{version}", { version: data.targetSchema })
      : t("Schema v{from} → v{to}", { from: data.schema, to: data.targetSchema }),
  );
  if (data.migrationSteps > 0) segments.push(t("将升级 {count} 个 Schema 版本", { count: data.migrationSteps }));
  if (data.repairs.length > 0) segments.push(t("{count} 项可安全修复", { count: data.repairs.length }));
  segments.push(t("{count} 个资产 · {bytes} 字节", { count: data.assetSummary.count, bytes: data.assetSummary.totalBytes }));
  segments.push(data.assetSummary.verified ? t("资源校验通过") : t("资源校验未通过"));
  if (data.includesKeys) segments.push(t("含加密 API Key"));
  return segments.join(' · ');
}

async function downloadBackupArchive(wire: Response): Promise<void> {
  const header = wire.headers.get('Content-Disposition') ?? '';
  const suggested = header.match(/filename="([^"]+)"/)?.[1];
  const objectUrl = URL.createObjectURL(await wire.blob());
  const trigger = document.createElement('a');
  trigger.href = objectUrl;
  trigger.download = suggested ?? `yanfield${backupFormat.BACKUP_EXTENSION}`;
  portal.yanfieldPortal().appendChild(trigger);
  trigger.click();
  trigger.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function BackupSection({ novels, saveSettings, refresh }: BackupSectionProps) {
  const t = i18n.useT();
  const locale = i18n.useLocale();
  const ids = React.useId();
  const guard = nav.useEditorSaveGuard();
  const { toast } = kit.useToast();
  const [panel, dispatch] = React.useReducer(panelReducer, BLANK_PANEL);
  const lockedRef = React.useRef(false);
  const pickerRef = React.useRef<HTMLInputElement>(null);
  const working = panel.job !== 'idle';
  const inspection = panel.inspection;

  React.useEffect(() => {
    const incoming = backupHandoff.takePendingImport();
    if (!incoming) return;
    dispatch({ type: 'open', sheet: 'import' });
    dispatch({ type: 'pickArchive', file: incoming });
  }, []);

  const closeSheet = () => {
    if (lockedRef.current) return;
    dispatch({ type: 'close' });
  };

  const runJob = (kind: Exclude<JobKind, 'idle'>, task: () => Promise<void>) => {
    if (lockedRef.current) return;
    lockedRef.current = true;
    dispatch({ type: 'start', job: kind });
    void (async () => {
      try {
        await task();
      } catch (cause) {
        dispatch({ type: 'fail', message: cause instanceof Error ? cause.message : t('备份流程中断，请再试一次') });
      } finally {
        lockedRef.current = false;
        dispatch({ type: 'finish' });
      }
    })();
  };

  const flushBeforeTransfer = async () => {
    await guard.flush();
    await saveSettings();
  };

  const startExport = () => {
    runJob('export', async () => {
      const sealed = panel.reach === 'all' && panel.withKeys;
      if (sealed && panel.passphrase.length < 8) {
        dispatch({ type: 'fail', message: t('加密口令长度须为 8 至 256 个字符') });
        return;
      }
      await flushBeforeTransfer();
      let prefs: unknown;
      try {
        const pickedIds = panel.reach === 'all' ? novels.map((book) => book.id) : panel.picked;
        prefs = backupPrefs.readBackupPreferences(window.localStorage, pickedIds, panel.reach === 'all');
      } catch {
        prefs = undefined;
      }
      const wire = await hub.hubFetch('/api/backup/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: panel.reach,
          novelIds: panel.picked,
          password: sealed ? panel.passphrase : '',
          includeKeys: sealed,
          preferences: prefs,
        }),
      });
      if (!wire.ok) await clientApi.parseResponse(wire);
      await downloadBackupArchive(wire);
      dispatch({ type: 'done' });
      toast({ title: t('备份包已生成'), tone: 'success' });
    });
  };

  const runImport = (intent: 'preview' | 'copy' | 'restore') => {
    const archive = panel.archive;
    if (!archive || (intent !== 'preview' && !inspection)) return;
    runJob(intent === 'preview' ? 'preview' : intent === 'copy' ? 'copy' : 'restore', async () => {
      if (archive.size > backupFormat.MAX_BACKUP_FILE) {
        dispatch({ type: 'fail', message: t('备份文件超出体积上限，请分批导出作品') });
        return;
      }
      if (intent !== 'preview') await flushBeforeTransfer();
      const form = new FormData();
      form.set('file', archive);
      form.set('intent', intent);
      form.set('password', panel.passphrase);
      if (inspection && intent !== 'preview') form.set('fingerprint', inspection.fingerprint);
      if (intent === 'copy') panel.picked.forEach((id) => form.append('novelId', id));
      const wire = await hub.hubFetch('/api/backup/import', {
        method: 'POST',
        headers: { 'X-Yanfield-Backup': '1' },
        body: form,
      });
      if (intent === 'preview') {
        const probe = await clientApi.parseResponse<BackupPreview>(wire);
        dispatch({ type: 'inspectionReady', inspection: probe });
        return;
      }
      const summary = await clientApi.parseResponse<BackupImportResult>(wire);
      try {
        backupPrefs.writeBackupPreferences(window.localStorage, summary.preferences);
      } catch {
        toast({ title: t('数据库已恢复，但浏览器偏好未能保存'), tone: 'error' });
      }
      dispatch({ type: 'done' });
      if (intent === 'restore') {
        revision.setWorkspaceRevision(summary.workspaceRevision);
        clientApi.notifyBackupRestored();
        toast({ title: t('整库已恢复'), description: t('恢复前的数据库备份已写入数据目录。'), tone: 'success' });
      } else {
        clientApi.notifyDataChanged('novels');
        refresh();
        toast({ title: t('成功导入 {count} 部作品', { count: summary.books }), tone: 'success' });
      }
    });
  };

  const hasBlocking = Boolean(inspection && inspection.blockingErrors.length > 0);
  const failureNotice = panel.failure ? (
    <p role='alert' className='rounded-lg border border-danger/25 bg-danger/5 px-3 py-2 text-xs text-danger'>
      {panel.failure}
    </p>
  ) : null;
  const scopeChoices = [
    { key: 'all' as const, label: t('整库备份'), enabled: true },
    { key: 'books' as const, label: t('选择作品'), enabled: novels.length > 0 },
  ];

  return (
    <UiCard className='rounded-2xl border-line p-5'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div className='min-w-0'>
          <h3 className='flex items-center gap-2 text-[0.84rem] font-semibold text-ink'>
            <span className='grid h-8 w-8 place-items-center rounded-lg bg-accent-soft text-accent'>
              <HardDriveDownload className='h-4 w-4' aria-hidden />
            </span>
            {t('备份与恢复')}
          </h3>
          <p className='mt-2 max-w-2xl text-xs leading-6 text-ink-2'>
            {t('把整座书架连同偏好一起打包，或只带走所选作品的正文、设定、资料与 AI 对话。')}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          <UiButton size='sm' icon={<Download className='h-3.5 w-3.5' />} onClick={() => dispatch({ type: 'open', sheet: 'export' })}>
            {t('导出备份')}
          </UiButton>
          <UiButton variant='secondary' size='sm' icon={<Upload className='h-3.5 w-3.5' />} onClick={() => dispatch({ type: 'open', sheet: 'import' })}>
            {t('导入备份')}
          </UiButton>
        </div>
      </div>

      <div className='mt-4 grid gap-2 rounded-2xl border border-line bg-gradient-to-br from-accent-soft/35 via-surface-2/60 to-surface-2/40 p-3 sm:grid-cols-3'>
        <OverviewTile caption={t('备份范围')} value={`${t('整库备份')} · ${t('{count} 部作品', { count: novels.length })}`} />
        <OverviewTile caption={t('选择作品')} value={t('作品备份')} />
        <OverviewTile caption={t('备份密码')} value={t('加密整库并写入模型服务 API Key')} />
      </div>

      <div className='mt-4 grid gap-[0.625rem] lg:grid-cols-2'>
        <SectionCard
          icon={<LockKeyhole className='h-4 w-4' aria-hidden />}
          title={t('加密导出')}
          body={t('整库或选定作品打包为备份文件；填写口令后才会写入模型服务 API Key。')}
        />
        <SectionCard
          icon={<ArchiveRestore className='h-4 w-4' aria-hidden />}
          title={t('导入恢复')}
          body={t('先预览备份内容，再把选定作品导入为副本，或用整库覆盖恢复。')}
        />
        <SectionCard
          icon={<Clock3 className='h-4 w-4' aria-hidden />}
          title={t('自动备份与保留')}
          body={t('定时备份与保留份数由下方「定时备份」管理，定时备份不包含模型服务 API Key。')}
        />
        <SectionCard
          icon={<History className='h-4 w-4' aria-hidden />}
          title={t('历史恢复点')}
          body={t('整库恢复前会自动保存恢复点，可在下方「恢复日志」回滚到之前的状态。')}
        />
      </div>

      <UiDialog
        open={panel.sheet === 'export'}
        onClose={closeSheet}
        title={t('导出备份')}
        footer={
          <div className={FOOTER_ROW}>
            <UiButton variant='ghost' disabled={working} onClick={closeSheet}>
              {t('取消')}
            </UiButton>
            <UiButton loading={working} disabled={panel.reach === 'books' && panel.picked.length === 0} onClick={startExport}>
              {t('下载备份')}
            </UiButton>
          </div>
        }
      >
        <div className={FIELD_STACK}>
          <div role='radiogroup' aria-label={t('备份范围')} className='text-[0.8125rem] text-ink'>
            <div className='mb-2 font-medium'>{t('备份范围')}</div>
            <div className='flex flex-wrap gap-x-5 gap-y-2'>
              {scopeChoices.map((choice) => (
                <label key={choice.key} className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name={`${ids}-scope`}
                    className='accent-accent'
                    checked={panel.reach === choice.key}
                    disabled={working || !choice.enabled}
                    onChange={() => dispatch({ type: 'range', reach: choice.key })}
                  />
                  <span>{choice.label}</span>
                </label>
              ))}
            </div>
          </div>
          {panel.reach === 'books' ? (
            <BookPickerList rows={novels} picked={panel.picked} locked={working} onToggle={(id) => dispatch({ type: 'toggleBook', id })} />
          ) : (
            <>
              <p className={NOTE_BOX}>{t('整库档涵盖所有作品、易书设置、提示词预设、模型服务配置与写作统计。')}</p>
              <label className='flex items-start gap-2 text-[0.8125rem] text-ink'>
                <input
                  type='checkbox'
                  className='mt-0.5 accent-accent'
                  checked={panel.withKeys}
                  disabled={working}
                  onChange={(event) => dispatch({ type: 'setKeys', value: event.target.checked })}
                />
                <span>{t('加密整库并写入模型服务 API Key')}</span>
              </label>
              {panel.withKeys ? (
                <SecretEntry
                  id={`${ids}-export-password`}
                  label={t('备份密码')}
                  hint={t('恢复时须输入同一口令，请妥善保管。')}
                  value={panel.passphrase}
                  autoComplete='new-password'
                  minLength={8}
                  maxLength={256}
                  disabled={working}
                  onChange={(next) => dispatch({ type: 'setPassphrase', value: next })}
                />
              ) : null}
            </>
          )}
          {failureNotice}
        </div>
      </UiDialog>

      <UiDialog
        open={panel.sheet === 'import'}
        onClose={closeSheet}
        title={t('导入备份')}
        footer={
          <div className={FOOTER_ROW}>
            <UiButton variant='ghost' disabled={working} onClick={closeSheet}>
              {t('取消')}
            </UiButton>
            {!inspection ? (
              <UiButton loading={working} disabled={!panel.archive} onClick={() => runImport('preview')}>
                {t('预览备份')}
              </UiButton>
            ) : (
              <>
                {inspection.scope === 'all' ? (
                  <UiButton variant='danger' disabled={working || hasBlocking} onClick={() => dispatch({ type: 'askRestore', open: true })}>
                    {t('恢复整库')}
                  </UiButton>
                ) : null}
                <UiButton loading={working} disabled={panel.picked.length === 0 || hasBlocking} onClick={() => runImport('copy')}>
                  {t('导入为副本')}
                </UiButton>
              </>
            )}
          </div>
        }
      >
        <div className={FIELD_STACK}>
          <input
            ref={pickerRef}
            hidden
            type='file'
            accept={backupFormat.BACKUP_EXTENSION}
            aria-label={t('易书备份文件')}
            disabled={working}
            onChange={(event) => dispatch({ type: 'pickArchive', file: event.target.files?.[0] ?? null })}
          />
          <div className='flex flex-wrap items-center gap-[0.625rem]'>
            <UiButton variant='secondary' size='sm' disabled={working} onClick={() => pickerRef.current?.click()}>
              {t('选择备份文件')}
            </UiButton>
            {panel.archive ? <span className='min-w-0 break-all text-xs text-ink-2'>{panel.archive.name}</span> : null}
          </div>
          <SecretEntry
            id={`${ids}-import-password`}
            label={t('备份口令（加密文件必填）')}
            value={panel.passphrase}
            autoComplete='off'
            maxLength={256}
            disabled={working}
            onChange={(next) => dispatch({ type: 'setPassphrase', value: next })}
          />
          {inspection ? (
            <>
              <p className={NOTE_BOX}>{inspectionHeadline(inspection, locale, t)}</p>
              {inspection.blockingErrors.length > 0 ? (
                <div role='alert' className='rounded-lg border border-danger/25 bg-danger/5 p-3 text-[0.72rem] text-danger'>
                  <div className='font-medium'>{t('预演发现阻断问题')}</div>
                  <ul className='mt-1.5 space-y-1'>
                    {inspection.blockingErrors.map((item, index) => (
                      <li key={`${item.code}:${item.path}:${index}`} className='break-words font-mono text-[0.66rem]'>
                        {item.code} · {item.path} · {item.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {inspection.warnings.length > 0 ? (
                <details className='rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-[0.6875rem] text-ink-3'>
                  <summary className='cursor-pointer'>{t('预演提示')}（{inspection.warnings.length}）</summary>
                  <ul className='mt-1.5 space-y-1'>
                    {inspection.warnings.map((item, index) => (
                      <li key={`${item.code}:${item.path}:${index}`} className='break-words'>
                        {item.code} · {item.path} · {item.message}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {inspection.books.length > 0 ? (
                <BookPickerList
                  rows={inspectionBookRows(inspection.books, t)}
                  picked={panel.picked}
                  locked={working || hasBlocking}
                  onToggle={(id) => dispatch({ type: 'toggleBook', id })}
                />
              ) : null}
              {inspection.scope === 'all' ? (
                <p className='text-xs text-ink-3/80 tracking-[0.01em]'>{t('勾选作品只会追加副本；整库恢复始终以整个文件为准。')}</p>
              ) : null}
            </>
          ) : null}
          {failureNotice}
        </div>
      </UiDialog>

      <UiConfirm
        title={t('恢复整库')}
        confirmText={t('替换并恢复')}
        open={panel.askRestore}
        loading={working}
        danger
        description={t('书架现有 {count} 部作品与易书设置都将被替换；替换前易书会自动把当前数据库备份到数据目录。', {
          count: inspection?.localBooks ?? 0,
        })}
        onConfirm={() => runImport('restore')}
        onClose={() => {
          if (!lockedRef.current) dispatch({ type: 'askRestore', open: false });
        }}
      />
    </UiCard>
  );
}
