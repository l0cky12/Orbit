export type AxNode = {
  nodeId: string;
  ignored: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  backendDOMNodeId?: number;
};

export type ControlRef = { element: number; label: string };

const CONTROLS = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'searchbox', 'slider',
  'spinbutton', 'switch', 'tab', 'textbox', 'treeitem',
  'ColorWell', 'Date', 'DateTime', 'DisclosureTriangle', 'InputTime', 'PopUpButton',
]);
const INLINE = new Set(['StaticText', 'emphasis', 'strong', 'code', 'mark', 'subscript', 'superscript', 'time', 'Abbr', 'image', 'LineBreak']);
const STATES = ['checked', 'disabled', 'expanded', 'selected'];

/** Stands for a value that came from a saved login. */
export const SAVED_LOGIN = '(from the saved login)';

export const inOneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const textOf = (value: { value?: unknown } | undefined) => inOneLine(String(value?.value ?? ''));

export const labelOf = (node: AxNode) => textOf(node.name);
export const isControl = (node: AxNode) => !node.ignored && CONTROLS.has(textOf(node.role));

function describeControl(node: AxNode, value: string): string {
  const states = (node.properties ?? []).filter(({ name, value: state }) => STATES.includes(name) && ![false, 'false', undefined].includes(state.value as string)).map(({ name }) => name);
  return `[${[textOf(node.role), node.backendDOMNodeId, JSON.stringify(labelOf(node)), ...(value ? [`value ${JSON.stringify(value)}`] : []), ...states].join(' ')}]`;
}

export function pageLines(nodes: AxNode[], hiddenValues: ReadonlySet<string>): string[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
  let line: string[] = [];
  let isIndented = false;
  const endLine = (isNextIndented = false) => {
    const raw = line.join('');
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text) lines.push((isIndented ? raw.slice(0, raw.search(/[^ \t]/)) : '') + text);
    line = [];
    isIndented = isNextIndented;
  };
  const [root] = nodes;
  // The tree can be deeper than the call stack allows, so this keeps its own stack.
  const steps: (AxNode | 'end of block')[] = root ? [root] : [];
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if (step === 'end of block') {
      endLine();
      continue;
    }
    const role = textOf(step.role);
    if (isControl(step)) {
      const value = textOf(step.value);
      const isHidden = hiddenValues.has(value);
      line.push(` ${describeControl(step, isHidden ? SAVED_LOGIN : value)} `);
      if (isHidden || !['combobox', 'listbox', 'PopUpButton'].includes(role)) continue;
    } else if (!step.ignored && role === 'image') {
      if (labelOf(step)) line.push(` (image: ${labelOf(step)}) `);
      continue;
    } else if (!step.ignored && role === 'StaticText') {
      // Chromium leaves a line break only in text that shows one, such as preformatted text.
      for (const [index, text] of String(step.name?.value ?? '').split('\n').entries()) {
        if (index > 0) endLine(true);
        line.push(text);
      }
      continue;
    } else if (!step.ignored && !INLINE.has(role)) {
      endLine();
      if (role === 'heading') line.push('# ');
      steps.push('end of block');
    }
    for (const id of (step.childIds ?? []).toReversed()) {
      const child = byId.get(id);
      if (child) steps.push(child);
    }
  }
  endLine();
  return lines;
}
