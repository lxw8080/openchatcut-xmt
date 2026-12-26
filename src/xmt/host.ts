// xmt 宿主契约（app/templates/editor/index.html 在 Vite 入口之前注入）。
// 工程读写、候选替换、素材搜索全部走本站 API；编辑器永远跑在 /editor/<job>
// 外壳里，没有独立后端。

export type XmtLocalExportTarget = 'mp4' | 'jianying';

export interface XmtLocalExportState {
  busy: boolean;
  message: string;
  launchUrl: string;
}

// 宿主唯一持有凭证、请求与进度；导出弹窗可随时卸载，再打开继续展示同一状态。
export interface XmtLocalExport {
  getSnapshot: () => XmtLocalExportState;
  subscribe: (listener: () => void) => () => void;
  start: () => Promise<void>;
}

export interface XmtEditorHost {
  jobId: number | string;
  projectName: string | null;
  csrfToken: string;
  projectUrl: string;
  reviewCommentsUrl: string;
  compositionReviewUrl: string;
  projectMetaUrl: string;
  projectLibraryUrl: string;
  candidatesUrl: (segmentId: string) => string;
  searchUrl: string;
  libraryUrl: string;
  previewProxyEndpoint: string;
  localExports?: Partial<Record<XmtLocalExportTarget, XmtLocalExport>>;
}

interface XmtWindow {
  __XMT_EDITOR__?: Partial<XmtEditorHost>;
}

function normalize(value: Partial<XmtEditorHost> | undefined): XmtEditorHost | null {
  if (!value || typeof window === 'undefined') return null;
  if (typeof value.projectUrl !== 'string' || typeof value.csrfToken !== 'string') return null;
  return {
    jobId: value.jobId ?? '',
    projectName: typeof value.projectName === 'string' ? value.projectName : null,
    csrfToken: value.csrfToken,
    projectUrl: value.projectUrl,
    reviewCommentsUrl: value.reviewCommentsUrl ?? '',
    compositionReviewUrl: value.compositionReviewUrl ?? '',
    projectMetaUrl: value.projectMetaUrl ?? '',
    projectLibraryUrl: value.projectLibraryUrl ?? '',
    candidatesUrl: typeof value.candidatesUrl === 'function' ? value.candidatesUrl : () => '',
    searchUrl: value.searchUrl ?? '',
    libraryUrl: value.libraryUrl ?? '',
    previewProxyEndpoint: value.previewProxyEndpoint ?? '',
    localExports: value.localExports,
  };
}

export function xmtHost(): XmtEditorHost | null {
  if (typeof window === 'undefined') return null;
  return normalize((window as unknown as XmtWindow).__XMT_EDITOR__);
}

export function requireXmtHost(): XmtEditorHost {
  const host = xmtHost();
  if (!host) {
    throw new Error('缺少宿主桥接（window.__XMT_EDITOR__），无法加载编辑器。');
  }
  return host;
}
