import tseslint from 'typescript-eslint';

const directive = /^\s*(eslint|@ts-|\/\s*<)/;
const banner = /^[\s*]*[-=*#~_]{4,}|[-=*#~_]{4,}\s*$/m;
const narration = [
  /^(now|next|then|first|finally|here|again),? (we|we'll|let's|let us|i)\b/i,
  /^(this|the following) (function|method|class|component|hook|file|module|code|variable|constant|block|line|section|helper)\b/i,
  /^step \d/i,
];
const reason = /\b(because|since|so|otherwise|unless|must|never|generated)\b/i;
const stem = (word) => word.replace(/(ing|ed|es|s|e)$/, '');
const fillers = new Set(
  (
    'a an the this that these those it its is are be to of for from in into on with and or if as by at all each every new our we ' +
    'set get return create call loop over through check whether initialize define declare import export update add increment decrement assign handle'
  )
    .split(' ')
    .map(stem),
);

const words = (text) =>
  text
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z\d]+/g) ?? [];

function restates(text, code) {
  const said = words(text).map(stem);
  if (said.length === 0) return false;
  const known = new Set(words(code).map(stem));
  return said.filter((word) => !fillers.has(word)).every((word) => known.has(word));
}

const proseTypes = new Set(['Identifier', 'Literal', 'MemberExpression', 'SequenceExpression', 'TemplateLiteral']);
const names = (nodes) => nodes.every((node) => node?.type === 'Identifier');
const isNotation = ({ type, callee, arguments: args, params, body, elements }) =>
  (type === 'CallExpression' && names([callee, ...args])) || (type === 'ArrowFunctionExpression' && names([...params, body])) || (type === 'ArrayExpression' && names(elements));
const readsAsProse = ({ type, expression }) =>
  type === 'LabeledStatement' || (type === 'ExpressionStatement' && (proseTypes.has(expression.type) || isNotation(expression)));

function parse(text) {
  try {
    const { ast } = tseslint.parser.parseForESLint(`async () => {\n${text}\n}`, { ecmaFeatures: { jsx: true } });
    return ast.body[0].expression.body.body;
  } catch (error) {
    if (error.name === 'TSError') return null;
    throw error;
  }
}

function isCode(text) {
  if (/[;{]$/.test(text) || /^[}\])]/.test(text)) return true;
  if (!/[=(){}<>[\];]|^(import|export|return|throw|await) /.test(text)) return false;
  const statements = parse(text);
  return statements !== null && !statements.every(readsAsProse);
}

const clean = (comment) =>
  comment.value
    .split('\n')
    .map((line) => line.replace(/^\s*\*+/, '').trim())
    .join('\n')
    .trim();

export default {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      code: 'Delete commented-out code. Git keeps the old version.',
      banner: 'Delete the divider. Split the file if it needs sections.',
      narration: 'Delete the narration. Keep a comment only for a reason the code cannot show.',
      restates: 'Delete the comment. It only repeats the code beside it.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    const nextTo = (comment) => {
      const line = sourceCode.lines[comment.loc.start.line - 1];
      const before = line.slice(0, comment.loc.start.column);
      if (before.trim()) return before;
      const next = sourceCode.getTokenAfter(comment);
      return next ? sourceCode.lines[next.loc.start.line - 1] : '';
    };

    const problem = (group) => {
      const text = group.map(clean).join('\n').trim();
      if (group.some((comment) => banner.test(comment.value))) return 'banner';
      if (isCode(text)) return 'code';
      if (!reason.test(text) && narration.some((pattern) => pattern.test(text))) return 'narration';
      if (restates(text, nextTo(group.at(-1)))) return 'restates';
      return null;
    };

    return {
      Program() {
        const groups = [];
        for (const comment of sourceCode.getAllComments()) {
          if (comment.type === 'Shebang' || directive.test(comment.value)) continue;
          const last = groups.at(-1)?.at(-1);
          const continues = last?.type === 'Line' && comment.type === 'Line' && last.loc.end.line + 1 === comment.loc.start.line;
          if (continues) groups.at(-1).push(comment);
          else groups.push([comment]);
        }
        for (const group of groups) {
          const messageId = problem(group);
          if (messageId) context.report({ loc: { start: group[0].loc.start, end: group.at(-1).loc.end }, messageId });
        }
      },
    };
  },
};
