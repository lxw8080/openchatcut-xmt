// Editor overlays are rendered only while their props object is non-null, i.e.
// after the user opens them. Lazy-loading keeps the export pipeline and modal
// trees out of the first-paint bundle while idle prefetch warms them in the
// background so first open stays instant.
import { lazy } from 'react';
import { useIdlePrefetch } from '../ui/idlePrefetch';

const loadExportDialog = () => import('../export/ExportDialog');
const loadDesignStylePanel = () => import('../components/settings/DesignStylePanel');
const loadVersionHistory = () => import('../components/VersionHistory');
const loadShortcutsDialog = () => import('../shortcuts/ShortcutsDialog');
const loadChatPanel = () => import('../components/chat/ChatPanel');
const loadMobileEditorWorkspace = () => import('./MobileEditorWorkspace');

export const ExportDialog = lazy(() => loadExportDialog().then((m) => ({ default: m.ExportDialog })));
export const DesignStylePanel = lazy(() => loadDesignStylePanel().then((m) => ({ default: m.DesignStylePanel })));
export const VersionHistory = lazy(() => loadVersionHistory().then((m) => ({ default: m.VersionHistory })));
export const ShortcutsDialog = lazy(() => loadShortcutsDialog().then((m) => ({ default: m.ShortcutsDialog })));
export const ChatPanel = lazy(() => loadChatPanel().then((m) => ({ default: m.ChatPanel })));
export const MobileEditorWorkspace = lazy(() => loadMobileEditorWorkspace().then((m) => ({ default: m.MobileEditorWorkspace })));

const DIALOG_LOADERS = [
  loadExportDialog, loadDesignStylePanel, loadVersionHistory, loadShortcutsDialog,
];

/** Fetch the overlay chunks once the editor is idle, so opening one is instant. */
export function useWorkspaceDialogPrefetch(): void {
  useIdlePrefetch(DIALOG_LOADERS);
}
