export const WELCOME_INPUT = "__welcome__";

const DEFAULT_GROUP_ID = "group-1";
const MAX_PERSISTED_GROUPS = 4;

function cleanText(value) {
  return typeof value === "string" ? value.trim().replaceAll("\\", "/") : "";
}

function unique(values) {
  const result = [];
  const seen = new Set();
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

function normalizeGroup(group, fallbackId) {
  const id = cleanText(group?.id) || fallbackId;
  const tabs = unique(
    (Array.isArray(group?.tabs) ? group.tabs : []).map(cleanText),
  );
  let active = cleanText(group?.active);
  if (!tabs.includes(active)) {
    active = tabs[0] || "";
  }
  const mru = unique(
    [active, ...(Array.isArray(group?.mru) ? group.mru : []).map(cleanText)]
      .filter((input) => tabs.includes(input)),
  );
  return { id, tabs, active, mru };
}

export function normalizeEditorGroups(groups, activeGroup = "", limit = MAX_PERSISTED_GROUPS) {
  const result = [];
  const ids = new Set();
  for (const candidate of Array.isArray(groups) ? groups : []) {
    const normalized = normalizeGroup(candidate, `group-${result.length + 1}`);
    if (ids.has(normalized.id) || result.length >= limit) {
      continue;
    }
    ids.add(normalized.id);
    result.push(normalized);
  }
  if (!result.length) {
    result.push(normalizeGroup({ id: DEFAULT_GROUP_ID }, DEFAULT_GROUP_ID));
  }
  const nextActive = result.some((group) => group.id === activeGroup)
    ? activeGroup
    : result[0].id;
  return { groups: result, activeGroup: nextActive };
}

function cloneGroups(groups) {
  return groups.map((group) => ({
    id: group.id,
    tabs: [...group.tabs],
    active: group.active,
    mru: [...group.mru],
  }));
}

export class EditorGroups {
  constructor(groups, activeGroup, maxGroups = 2) {
    this.maxGroups = maxGroups;
    this.replace(groups, activeGroup);
  }

  replace(groups, activeGroup) {
    const normalized = normalizeEditorGroups(groups, activeGroup, this.maxGroups);
    this.groups = normalized.groups;
    this.activeGroupId = normalized.activeGroup;
  }

  toJSON() {
    return cloneGroups(this.groups);
  }

  get activeGroup() {
    return this.getGroup(this.activeGroupId);
  }

  getGroup(id) {
    return this.groups.find((group) => group.id === id);
  }

  activateGroup(id) {
    if (!this.getGroup(id)) {
      return false;
    }
    this.activeGroupId = id;
    return true;
  }

  activate(groupId, input) {
    const group = this.getGroup(groupId);
    if (!group || !group.tabs.includes(input)) {
      return false;
    }
    group.active = input;
    group.mru = [input, ...group.mru.filter((value) => value !== input)];
    this.activeGroupId = groupId;
    return true;
  }

  open(groupId, input) {
    const group = this.getGroup(groupId);
    if (!group || !input) {
      return false;
    }
    if (!group.tabs.includes(input)) {
      group.tabs.push(input);
    }
    return this.activate(groupId, input);
  }

  close(groupId, input) {
    const groupIndex = this.groups.findIndex((group) => group.id === groupId);
    const group = this.groups[groupIndex];
    if (!group || !group.tabs.includes(input)) {
      return null;
    }

    const tabIndex = group.tabs.indexOf(input);
    const wasActive = group.active === input;
    group.tabs = group.tabs.filter((value) => value !== input);
    group.mru = group.mru.filter((value) => value !== input);
    if (wasActive) {
      group.active =
        group.mru[0] ||
        group.tabs[Math.min(tabIndex, group.tabs.length - 1)] ||
        "";
    }

    let removedGroupId = "";
    if (!group.tabs.length && this.groups.length > 1) {
      removedGroupId = group.id;
      this.groups.splice(groupIndex, 1);
      if (this.activeGroupId === group.id) {
        const neighborIndex = Math.min(groupIndex, this.groups.length - 1);
        this.activeGroupId = this.groups[Math.max(0, neighborIndex)].id;
      }
    }

    return {
      group,
      nextActive: group.active,
      removedGroupId,
      activeGroup: this.activeGroup,
    };
  }

  split(sourceGroupId, input = undefined) {
    const source = this.getGroup(sourceGroupId);
    if (!source || this.groups.length >= this.maxGroups) {
      return null;
    }

    let number = 1;
    while (this.getGroup(`group-${number}`)) {
      number++;
    }
    const copyInput = input === undefined ? source.active : input;
    const group = normalizeGroup(
      {
        id: `group-${number}`,
        tabs: copyInput ? [copyInput] : [],
        active: copyInput || "",
        mru: copyInput ? [copyInput] : [],
      },
      `group-${number}`,
    );
    this.groups.push(group);
    this.activeGroupId = group.id;
    return group;
  }

  join(sourceGroupId, targetGroupId) {
    const source = this.getGroup(sourceGroupId);
    const target = this.getGroup(targetGroupId);
    if (!source || !target || source === target) {
      return null;
    }

    const sourceActive = source.active;
    for (const input of source.tabs) {
      if (!target.tabs.includes(input)) {
        target.tabs.push(input);
      }
    }
    target.mru = unique([
      sourceActive,
      ...source.mru,
      ...target.mru,
      ...target.tabs,
    ]).filter((input) => target.tabs.includes(input));
    if (sourceActive) {
      target.active = sourceActive;
    }
    this.groups = this.groups.filter((group) => group !== source);
    this.activeGroupId = target.id;
    return target;
  }

  cycle(groupId, direction) {
    const group = this.getGroup(groupId);
    if (!group || group.tabs.length < 2) {
      return false;
    }
    const current = Math.max(group.tabs.indexOf(group.active), 0);
    const next =
      (current + direction + group.tabs.length) % group.tabs.length;
    return this.activate(groupId, group.tabs[next]);
  }

  references(input) {
    return this.groups.reduce(
      (count, group) => count + Number(group.tabs.includes(input)),
      0,
    );
  }

  renamePath(from, to) {
    const replace = (value) => {
      if (value === from) {
        return to;
      }
      return value.startsWith(`${from}/`)
        ? `${to}${value.slice(from.length)}`
        : value;
    };
    for (const group of this.groups) {
      group.tabs = unique(group.tabs.map(replace));
      group.mru = unique(group.mru.map(replace)).filter((value) =>
        group.tabs.includes(value),
      );
      group.active = replace(group.active);
      if (!group.tabs.includes(group.active)) {
        group.active = group.mru[0] || group.tabs[0] || "";
      }
    }
  }

  removePrefix(prefix) {
    const removed = (value) =>
      value === prefix || value.startsWith(`${prefix}/`);
    for (const group of this.groups) {
      group.tabs = group.tabs.filter((value) => !removed(value));
      group.mru = group.mru.filter((value) => !removed(value));
      if (removed(group.active)) {
        group.active = group.mru[0] || group.tabs[0] || "";
      }
    }
    const nonEmpty = this.groups.filter((group) => group.tabs.length);
    this.groups = nonEmpty.length
      ? nonEmpty
      : [normalizeGroup({ id: DEFAULT_GROUP_ID }, DEFAULT_GROUP_ID)];
    if (!this.groups.some((group) => group.id === this.activeGroupId)) {
      this.activeGroupId = this.groups[0].id;
    }
  }
}
