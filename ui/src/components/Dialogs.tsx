import { useEffect } from "react";
import { refocusAfterDialog } from "@/lib/actions";
import { useDialogOf, useStore } from "@/lib/store";
import { ConfirmDialog } from "./ConfirmDialog";
import { FilePicker, FileViewer } from "./FileViewer";
import { SessionPluginDialog } from "./AgentPlugins";
import { ForkSessionDialog } from "./ForkSessionDialog";
import { ImportAgentDialog } from "./ImportAgentDialog";
import { ImportClaudeDesktop } from "./ImportClaudeDesktop";
import { ImportHerdr } from "./ImportHerdr";
import { KeyHelp } from "./KeyHelp";
import { MoveSessionDialog } from "./MoveSessionDialog";
import { NewWorkspace, Rename } from "./NameDialogs";
import { Palette } from "./Palette";
import { RemoteScreen } from "./RemoteScreen";
import { SessionsDialog, WorkspacesDialog } from "./Pickers";
import { ResumeDialog } from "./ResumeDialog";
import { SettingsDialog } from "./SettingsDialog";
import { ShareSheet } from "./ShareSheet";
import { WorkSourceDialog } from "./WorkSourceDialog";
import { PanelIconDialog } from "./PanelIcon";
import { ProjectExtDialog } from "./ProjectExtDialog";

// Every store.dialog overlay, mounted once (App.tsx). Each dialog lives in its own file; store.dialog.kind picks which one is open.
export function Dialogs() {
  const d = useStore((s) => s.dialog);
  const open = !!d;
  // Held after closing (useDialogOf), so it stays mounted through its closing fade instead of vanishing
  const plugins = useDialogOf("sessionPlugins");
  // Closing any dialog (palette, settings, …) puts the cursor back in the focused pane's input
  useEffect(() => {
    if (!open) refocusAfterDialog();
  }, [open]);
  return (
    <>
      <Palette open={d?.kind === "palette"} />
      <KeyHelp open={d?.kind === "help"} />
      <SettingsDialog open={d?.kind === "settings"} />
      <RemoteScreen open={d?.kind === "screen"} />
      <MoveSessionDialog />
      <ForkSessionDialog />
      {plugins.d && <SessionPluginDialog key={plugins.d.sessionId} id={plugins.d.sessionId} open={plugins.open} />}
      <SessionsDialog open={d?.kind === "sessions"} />
      <WorkspacesDialog open={d?.kind === "workspaces"} />
      <Rename />
      <NewWorkspace open={d?.kind === "newWorkspace" || d?.kind === "editWorkspace"} editId={d?.kind === "editWorkspace" ? d.id : undefined} />
      <ImportHerdr open={d?.kind === "importHerdr"} />
      <ImportClaudeDesktop open={d?.kind === "importClaudeDesktop"} />
      <ResumeDialog />
      <ShareSheet />
      <ImportAgentDialog />
      <FileViewer />
      <FilePicker />
      <ConfirmDialog />
      <WorkSourceDialog />
      <PanelIconDialog />
      <ProjectExtDialog />
    </>
  );
}
