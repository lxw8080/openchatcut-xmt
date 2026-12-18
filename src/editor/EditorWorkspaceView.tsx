import { Suspense, type ComponentProps } from 'react';
import { theme } from '../theme';
import { TopBar } from '../components/TopBar';
import type { ChatPanel as ChatPanelComponent } from '../components/chat/ChatPanel';
import { LibraryPanel } from '../library/LibraryPanel';
import { PreviewPanel } from '../components/PreviewPanel';
import { InspectorPanel } from '../components/InspectorPanel';
import { Timeline } from '../components/timeline/Timeline';
import { TimelineTabs } from '../components/timeline/TimelineTabs';
import { Divider } from '../components/Divider';
import { Icon } from '../components/icons';
import { useT } from '../i18n/locale';
import type { DesignStylePanel as DesignStylePanelComponent } from '../components/settings/DesignStylePanel';
import type { VersionHistory as VersionHistoryComponent } from '../components/VersionHistory';
import type { ShortcutsDialog as ShortcutsDialogComponent } from '../shortcuts/ShortcutsDialog';
import type { ExportDialog as ExportDialogComponent } from '../export/ExportDialog';
import { AppToastHost } from '../ui/AppToastHost';
import { useMobileEditorLayout } from './useMobileEditorLayout';
import {
  ChatPanel,
  DesignStylePanel,
  ExportDialog,
  MobileEditorWorkspace,
  ShortcutsDialog,
  useWorkspaceDialogPrefetch,
  VersionHistory,
} from './workspaceDialogs';
import './mobile-editor.css';

export interface EditorWorkspaceViewProps {
  gridTemplateColumns: string;
  gridTemplateRows: string;
  topBar: ComponentProps<typeof TopBar>;
  exportDialog: ComponentProps<typeof ExportDialogComponent> | null;
  designStylePanel: ComponentProps<typeof DesignStylePanelComponent> | null;
  versionHistory: ComponentProps<typeof VersionHistoryComponent> | null;
  shortcutsDialog: ComponentProps<typeof ShortcutsDialogComponent> | null;
  chatPanel: ComponentProps<typeof ChatPanelComponent>;
  chatCollapsed: boolean;
  onResizeChat: ComponentProps<typeof Divider>['onResize'];
  libraryPanel: ComponentProps<typeof LibraryPanel>;
  onResizeLibrary: ComponentProps<typeof Divider>['onResize'];
  previewPanel: ComponentProps<typeof PreviewPanel>;
  inspectorPanel: ComponentProps<typeof InspectorPanel> | null;
  onResizeTimeline: ComponentProps<typeof Divider>['onResize'];
  timelineTabs: ComponentProps<typeof TimelineTabs>;
  timeline: ComponentProps<typeof Timeline>;
}


function renderLibrary(props: EditorWorkspaceViewProps) {
  return (
    <div style={{ gridColumn: 3, gridRow: 2, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
      <LibraryPanel {...props.libraryPanel} />
    </div>
  );
}

function renderPreview(props: EditorWorkspaceViewProps) {
  return (
    <div className="cc-preview-workspace" style={{ gridColumn: 5, gridRow: 2 }}>
      <PreviewPanel {...props.previewPanel} />
      {props.inspectorPanel && !props.inspectorPanel.collapsed && <InspectorPanel {...props.inspectorPanel} />}
    </div>
  );
}

function renderTimeline(props: EditorWorkspaceViewProps) {
  return (
    <div style={{ gridColumn: '3 / -1', gridRow: 4, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
      <TimelineTabs {...props.timelineTabs} />
      <Timeline {...props.timeline} />
    </div>
  );
}

function CollapsedChatRail({ onExpand }: { onExpand: () => void }) {
  const t = useT();
  return (
    <aside
      className="cc-chat-panel collapsed"
      data-cc-shortcut-surface="agent-chat"
      tabIndex={-1}
      style={{
        gridColumn: 1,
        gridRow: '2 / 5',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
        padding: '10px 0',
        borderRight: `0.5px solid ${theme.border}`,
        background: theme.panel,
      }}
    >
      <button
        type="button"
        onClick={onExpand}
        title={t('展开 OpenChatCut Agent')}
        style={{ background: 'none', border: 'none', color: theme.textDim, cursor: 'pointer', fontSize: 14 }}
      >
        <span style={{ transform: 'rotate(-90deg)', display: 'inline-flex' }}>
          <Icon name="chevronDown" size={14} />
        </span>
      </button>
      <div className="cc-chat-collapsed-brand">OpenChatCut</div>
    </aside>
  );
}

export function EditorWorkspaceView(props: EditorWorkspaceViewProps) {
  useWorkspaceDialogPrefetch();
  const mobile = useMobileEditorLayout();
  if (mobile) {
    return (
      <Suspense fallback={null}>
        <MobileEditorWorkspace {...props} />
      </Suspense>
    );
  }
  return (
    <div
      className="cc-editor-shell"
      style={{
        display: 'grid',
        gridTemplateColumns: props.gridTemplateColumns,
        gridTemplateRows: props.gridTemplateRows,
        height: '100vh',
        overflow: 'hidden',
        background: theme.bg,
        color: theme.text,
        fontFamily: 'Geist, system-ui, -apple-system, sans-serif',
      }}
    >
      <TopBar {...props.topBar} />
      <Suspense fallback={null}>
        {props.exportDialog && <ExportDialog {...props.exportDialog} />}
        {props.designStylePanel && <DesignStylePanel {...props.designStylePanel} />}
        {props.versionHistory && <VersionHistory {...props.versionHistory} />}
        {props.shortcutsDialog && <ShortcutsDialog {...props.shortcutsDialog} />}
      </Suspense>
      {props.chatCollapsed ? (
        <CollapsedChatRail onExpand={props.chatPanel.onToggleCollapse} />
      ) : (
        <Suspense fallback={<CollapsedChatRail onExpand={props.chatPanel.onToggleCollapse} />}>
          <ChatPanel {...props.chatPanel} />
        </Suspense>
      )}
      <div style={{ gridColumn: 2, gridRow: '2 / 5' }}>
        {!props.chatCollapsed && <Divider onResize={props.onResizeChat} />}
      </div>
      {renderLibrary(props)}
      <div style={{ gridColumn: 4, gridRow: 2 }}>
        <Divider onResize={props.onResizeLibrary} />
      </div>
      {renderPreview(props)}
      <div style={{ gridColumn: '3 / -1', gridRow: 3 }}>
        <Divider orientation="horizontal" onResize={props.onResizeTimeline} />
      </div>
      {renderTimeline(props)}
      <AppToastHost />
    </div>
  );
}
