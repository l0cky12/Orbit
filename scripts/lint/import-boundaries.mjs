import { isBuiltin } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';

const zones = [
  { from: 'app/src/lib', may: ['app/src/lib'] },
  { from: 'app/src/core', may: ['app/src/core', 'app/src/lib'] },
  { from: 'app', may: ['app'] },
  { from: 'src', may: ['src'] },
  { from: 'test', may: ['test', 'src', 'dist'] },
  { from: 'prototypes', may: ['prototypes', 'src', 'dist'] },
  { from: 'prototype', may: ['prototype'] },
  { from: 'tools', may: ['tools'] },
  { from: 'scripts', may: ['scripts', 'tools', 'dist', 'docker'] },
];

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      zone: '{{from}}/ must not import {{target}}. It may import only from: {{may}}.',
      builtin: 'app/src runs in a browser, so it must not import the Node module "{{target}}".',
    },
  },
  create(context) {
    const toRepoPath = (path) => relative(context.cwd, path).split(sep).join('/');
    const file = toRepoPath(context.filename);
    const zone = zones.find(({ from }) => inside(file, from));
    if (!zone) return {};

    const check = (source) => {
      const target = source?.value;
      if (typeof target !== 'string') return;
      if (isBuiltin(target)) {
        if (inside(file, 'app/src')) context.report({ node: source, messageId: 'builtin', data: { target } });
        return;
      }
      if (!target.startsWith('.')) return;
      const path = toRepoPath(resolve(dirname(context.filename), target));
      if (zone.may.some((folder) => inside(path, folder))) return;
      context.report({ node: source, messageId: 'zone', data: { from: zone.from, target: path, may: zone.may.join(', ') } });
    };

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
    };
  },
};
