export const menuDefinitions = {
  file: {
    label: "文件",
    items: [
      { label: "新建文本文件", shortcut: "Ctrl+N", command: "file.new" },
      { label: "打开文件...", shortcut: "Ctrl+P", command: "file.open" },
      { label: "打开文件夹...", command: "file.openFolder" },
      { separator: true },
      { label: "保存", shortcut: "Ctrl+S", command: "file.save" },
      { label: "全部保存", shortcut: "Ctrl+Shift+S", command: "file.saveAll" },
      { separator: true },
      { label: "关闭编辑器", shortcut: "Ctrl+W", command: "file.closeEditor" },
      { label: "关闭文件夹", command: "file.closeFolder" },
      { separator: true },
      { label: "退出", command: "file.exit" },
    ],
  },
  edit: {
    label: "编辑",
    items: [
      { label: "撤销", shortcut: "Ctrl+Z", command: "edit.undo" },
      { label: "恢复", shortcut: "Ctrl+Y", command: "edit.redo" },
      { separator: true },
      { label: "剪切", shortcut: "Ctrl+X", command: "edit.cut" },
      { label: "复制", shortcut: "Ctrl+C", command: "edit.copy" },
      { label: "粘贴", shortcut: "Ctrl+V", command: "edit.paste" },
      { separator: true },
      { label: "查找", shortcut: "Ctrl+F", command: "edit.find" },
      { label: "在文件中替换", shortcut: "Ctrl+Shift+H", command: "edit.replace" },
    ],
  },
  selection: {
    label: "选择",
    items: [
      { label: "全选", shortcut: "Ctrl+A", command: "selection.all" },
      { label: "扩大选区", shortcut: "Shift+Alt+Right", command: "selection.expand" },
      { label: "向上复制行", shortcut: "Shift+Alt+Up", command: "selection.copyUp" },
      { label: "向下复制行", shortcut: "Shift+Alt+Down", command: "selection.copyDown" },
    ],
  },
  view: {
    label: "查看",
    items: [
      { label: "命令面板...", shortcut: "Ctrl+Shift+P", command: "view.commandPalette" },
      { separator: true },
      { label: "资源管理器", shortcut: "Ctrl+Shift+E", command: "view.explorer" },
      { label: "搜索", shortcut: "Ctrl+Shift+F", command: "view.search" },
      { label: "运行和调试", command: "view.run" },
      { label: "扩展", command: "view.extensions" },
      { separator: true },
      { label: "问题", shortcut: "Ctrl+Shift+M", command: "view.problems" },
      { label: "输出", shortcut: "Ctrl+Shift+U", command: "view.output" },
      { label: "终端", shortcut: "Ctrl+`", command: "view.terminal" },
      { separator: true },
      { label: "拆分编辑器", command: "view.splitEditor" },
      { label: "合并编辑器组", command: "view.joinEditorGroups" },
      { separator: true },
      { label: "外观", command: "view.appearance" },
      { label: "自动换行", shortcut: "Alt+Z", command: "view.wordWrap" },
    ],
  },
  go: {
    label: "转到",
    items: [
      { label: "后退", shortcut: "Alt+Left", command: "go.back" },
      { label: "前进", shortcut: "Alt+Right", command: "go.forward" },
      { separator: true },
      { label: "转到文件...", shortcut: "Ctrl+P", command: "go.file" },
      { label: "转到工作区中的符号...", shortcut: "Ctrl+T", command: "go.symbol" },
      { label: "转到编辑器中的符号...", shortcut: "Ctrl+Shift+O", command: "go.editorSymbol" },
      { label: "转到行/列...", shortcut: "Ctrl+G", command: "go.line" },
    ],
  },
  run: {
    label: "运行",
    items: [
      { label: "启动调试", shortcut: "F5", command: "run.start" },
      { label: "以非调试模式运行", shortcut: "Ctrl+F5", command: "run.noDebug" },
      { label: "运行任务...", command: "run.task" },
    ],
  },
  terminal: {
    label: "终端",
    items: [
      { label: "新建终端", shortcut: "Ctrl+Shift+`", command: "terminal.new" },
      { label: "选择终端配置文件...", command: "terminal.profile" },
      { label: "拆分终端", command: "terminal.split" },
      { label: "终止终端", command: "terminal.kill" },
      { separator: true },
      { label: "隐藏终端", shortcut: "Ctrl+`", command: "terminal.toggle" },
      { label: "运行任务...", command: "terminal.task" },
    ],
  },
  help: {
    label: "帮助",
    items: [
      { label: "欢迎", command: "help.welcome" },
      { label: "显示所有命令", shortcut: "F1", command: "help.commands" },
      { label: "查看文档", command: "help.docs" },
      { separator: true },
      { label: "关于", command: "help.about" },
    ],
  },
};

export function buildCommandList() {
  const result = [];
  const seen = new Set();
  for (const definition of Object.values(menuDefinitions)) {
    for (const item of definition.items) {
      if (item.separator || !item.command || seen.has(item.command)) {
        continue;
      }
      seen.add(item.command);
      result.push({
        id: item.command,
        title: item.label,
        category: definition.label,
        shortcut: item.shortcut || "",
      });
    }
  }
  return result;
}
