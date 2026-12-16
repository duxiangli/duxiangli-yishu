"use client";

import { useApi } from "@/lib/client/api";
import type { AiProfilesStatePublic } from "@/lib/ai/providers/types";
import { openSettingsDialog } from "@/components/settings/open";
import { useT } from "@/lib/i18n";
import type { AppSettings, ProviderConfig, ProviderKind } from "@/lib/types";

type ListedProvider = ProviderConfig & { hasKey?: boolean };

const needsSecret = (kind: ProviderKind): boolean => kind !== "demo" && kind !== "harness";

function gatewayServesModel(gateway: AiProfilesStatePublic | null | undefined): boolean {
  const list = gateway?.profiles ?? [];
  return list.some((profile) => profile.enabled && (profile.model.trim().length > 0 || (profile.models?.length ?? 0) > 0));
}

function selectProvider(items: ListedProvider[], wanted: string | null | undefined): ListedProvider | undefined {
  const enabled = items.filter((entry) => entry.enabled);
  if (wanted) {
    const exact = enabled.find((entry) => entry.id === wanted);
    if (exact) return exact;
  }
  return enabled.find((entry) => entry.kind === "demo") ?? enabled[0];
}

/** 当前对话模型没填 Key，或还停在离线演示时，在卡片上说明点了会怎样。 */
export function ModelKeyHint() {
  const tr = useT();
  const settingsQuery = useApi<AppSettings>("/api/settings");
  const providerQuery = useApi<{ items: ListedProvider[] }>("/api/providers");
  const gatewayQuery = useApi<AiProfilesStatePublic>("/api/ai/providers");
  const conf = settingsQuery.data;
  const providerData = providerQuery.data;
  if (conf == null || providerData == null) return null;
  if (gatewayServesModel(gatewayQuery.data)) return null;

  const chosen = selectProvider(providerData.items, conf.models.chat.providerId);
  const branch = chosen === undefined
    ? tr("还没有可用的模型。去设置里添加并启用一个多平台模型档位并填写 API Key，补全和衍生才会按这本书来写。")
    : chosen.kind === "harness" && !conf.models.chat.model
      ? tr("已接上宿主托管模型服务，但还没选择模型。去设置里拉取或填写模型 ID。")
      : chosen.kind === "demo"
        ? tr("当前是离线演示模型，没有 API Key。点「补全」或「衍生」只会填入示例句子，不是按这本书生成的。")
        : needsSecret(chosen.kind) && !chosen.hasKey
          ? tr("「{provider}」还没填 API Key。现在点「补全」或「衍生」会失败。", { provider: chosen.name })
          : "";
  if (branch === "") return null;
  const openProviders = () => openSettingsDialog("providers");
  const actionText = tr("去设置填写");
  return (
    <p className='leading-5 text-[12px] py-2.5 px-3.5 bg-accent-soft/60 border-line border rounded-lg text-ink-2'>
      {branch}{" "}
      <button type="button" className='hover:underline font-medium text-accent' onClick={openProviders}>
        {actionText}
      </button>
    </p>
  );
}
