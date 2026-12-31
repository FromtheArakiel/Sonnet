export async function executeWorkbenchCommand(commandId, context) {
  const {
    dialogs,
    session,
    createEntry,
    openLocalWorkspaceEntry,
    quickOpen,
    showCommandPalette,
    saveDocument,
    closeActiveEditor,
    triggerEditorAction,
    switchSidebar,
    toggleSidebar,
    sidebarVisible,
    toggleTerminal,
    toggleWordWrap,
    terminalController,
    showWelcomePage,
    splitEditorRight,
    joinEditorGroups,
  } = context;

  switch (commandId) {
    case "file.new":
      await createEntry("file");
      break;
    case "file.open":
      await openLocalWorkspaceEntry("file");
      break;
    case "go.file":
      await quickOpen.show();
      break;
    case "help.commands":
    case "view.commandPalette":
      showCommandPalette();
      break;
    case "file.save":
    case "file.saveAll":
      await saveDocument();
      break;
    case "file.closeEditor":
      await closeActiveEditor();
      break;
    case "file.openFolder":
      await openLocalWorkspaceEntry("folder");
      break;
    case "edit.undo":
      triggerEditorAction("undo");
      break;
    case "edit.redo":
      triggerEditorAction("redo");
      break;
    case "edit.cut":
      triggerEditorAction("editor.action.clipboardCutAction");
      break;
    case "edit.copy":
      triggerEditorAction("editor.action.clipboardCopyAction");
      break;
    case "edit.paste":
      triggerEditorAction("editor.action.clipboardPasteAction");
      break;
    case "edit.find":
      triggerEditorAction("actions.find");
      break;
    case "selection.all":
      triggerEditorAction("editor.action.selectAll");
      break;
    case "selection.expand":
      triggerEditorAction("editor.action.smartSelect.expand");
      break;
    case "selection.copyUp":
      triggerEditorAction("editor.action.copyLinesUpAction");
      break;
    case "selection.copyDown":
      triggerEditorAction("editor.action.copyLinesDownAction");
      break;
    case "view.explorer":
      switchSidebar("explorer");
      if (!sidebarVisible()) {
        toggleSidebar();
      }
      break;
    case "view.search":
      switchSidebar("search");
      if (!sidebarVisible()) {
        toggleSidebar();
      }
      break;
    case "view.terminal":
    case "terminal.toggle":
      toggleTerminal();
      break;
    case "view.wordWrap":
      toggleWordWrap();
      break;
    case "go.line":
      triggerEditorAction("editor.action.gotoLine");
      break;
    case "terminal.new":
      terminalController.create();
      break;
    case "terminal.profile":
      await terminalController.chooseProfile();
      break;
    case "terminal.kill":
      terminalController.killActive();
      break;
    case "help.welcome":
      await showWelcomePage();
      break;
    case "view.splitEditor":
      await splitEditorRight();
      break;
    case "view.joinEditorGroups":
      await joinEditorGroups();
      break;
    case "help.about":
      await dialogs.notice(
        "关于 Sonnet",
        `Sonnet ${session.version}`,
        `本地轻量文本编辑器\n工作区：${session.workspace}`,
      );
      break;
    case "file.closeFolder":
      await dialogs.unsupported("关闭文件夹");
      break;
    case "file.exit":
      await dialogs.unsupported("退出应用");
      break;
    case "edit.replace":
      await dialogs.unsupported("在文件中替换");
      break;
    case "view.run":
      await dialogs.unsupported("运行和调试");
      break;
    case "view.extensions":
      await dialogs.unsupported("扩展");
      break;
    case "view.problems":
      await dialogs.unsupported("问题");
      break;
    case "view.output":
      await dialogs.unsupported("输出");
      break;
    case "view.appearance":
      await dialogs.unsupported("外观设置");
      break;
    case "go.back":
    case "go.forward":
      await dialogs.unsupported("编辑器导航历史");
      break;
    case "go.symbol":
    case "go.editorSymbol":
      await dialogs.unsupported("转到符号");
      break;
    case "run.start":
    case "run.noDebug":
    case "run.task":
      await dialogs.unsupported("运行与调试");
      break;
    case "terminal.split":
      await dialogs.unsupported("拆分终端");
      break;
    case "terminal.task":
      await dialogs.unsupported("运行任务");
      break;
    case "help.docs":
      await dialogs.unsupported("在线帮助文档");
      break;
    default:
      await dialogs.unsupported(commandId);
  }
}
