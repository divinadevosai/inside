// Rewrites a JavaScript program so it reports what it does while it runs:
// every function call (with its arguments), every return value, every thrown error,
// and every variable that changes (with its line). The calls go to a tracer object, `__t`.
//
// Pure: source in, { code, fns } out. No DOM, so it can be tested in Node.
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import MagicString from 'magic-string';

const FN = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** The name a person would use for a function: its own name, or what it was assigned to. */
function nameOf(node, ancestors) {
  if (node.id?.name) return node.id.name;
  const parent = ancestors[ancestors.length - 2];
  const key = (k) => (k?.type === 'Identifier' ? k.name : k?.type === 'Literal' ? String(k.value) : k?.type === 'PrivateIdentifier' ? '#' + k.name : null);
  if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  if (parent?.type === 'ExportDefaultDeclaration') return 'default export';
  if (parent?.type === 'AssignmentExpression') return srcName(parent.left);
  if (parent?.type === 'Property') return key(parent.key) ?? 'anonymous';
  if (parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') {
    const ci = ancestors.findLastIndex((a) => a.type === 'ClassDeclaration' || a.type === 'ClassExpression');
    const cls = ancestors[ci];
    const m = key(parent.key) ?? 'method';
    const before = ancestors[ci - 1];
    const owner = cls?.id?.name ?? (before?.type === 'VariableDeclarator' && before.id.type === 'Identifier' ? before.id.name : null);
    return owner ? `${owner}.${m === 'constructor' ? 'constructor' : m}` : m;
  }
  if (parent?.type === 'CallExpression' || parent?.type === 'NewExpression') {
    const callee = srcName(parent.callee);
    return callee ? `${callee} callback` : 'callback';
  }
  return 'anonymous';
}

function srcName(n) {
  if (!n) return null;
  if (n.type === 'Identifier') return n.name;
  if (n.type === 'ThisExpression') return 'this';
  if (n.type === 'MemberExpression' && !n.computed) {
    const o = srcName(n.object);
    return o ? `${o}.${n.property.name ?? '#' + n.property?.name}` : n.property.name;
  }
  if (n.type === 'MemberExpression') {
    const o = srcName(n.object);
    return o ? `${o}[…]` : null;
  }
  return null;
}

/** The parameters as an array expression the tracer can read: plain names and rest params only. */
function argsOf(params) {
  const parts = [];
  for (const p of params) {
    if (p.type === 'Identifier') parts.push(p.name);
    else if (p.type === 'AssignmentPattern' && p.left.type === 'Identifier') parts.push(p.left.name);
    else if (p.type === 'RestElement' && p.argument.type === 'Identifier') parts.push('...' + p.argument.name);
    else parts.push('"(pattern)"');
  }
  return `[${parts.join(',')}]`;
}

function paramNames(params) {
  return params.map((p) =>
    p.type === 'Identifier' ? p.name : p.type === 'AssignmentPattern' && p.left.type === 'Identifier' ? p.left.name : p.type === 'RestElement' && p.argument.type === 'Identifier' ? '...' + p.argument.name : '{…}',
  );
}

/**
 * @param {string} source JavaScript source
 * @param {object} [opts]
 * @param {'inline' | 'wrap'} [opts.mode] 'inline' (the browser) keeps a simple call stack, which is right for
 *   synchronous code. 'wrap' (Node) runs each function body inside __t.run(call, ...), so the tracer can follow
 *   a call across awaits with AsyncLocalStorage, and overlapping async calls get the right parent.
 * @param {'script' | 'module'} [opts.sourceType]
 * @param {boolean} [opts.cjs] a CommonJS module, where a top-level return is allowed
 * @param {number} [opts.fnBase] first function id, so ids stay unique across the files of a project
 * @param {string} [opts.file] the file's path, recorded with each function
 * @param {number[]} [opts.lineMap] line in this source → line in the original file (when the source was reformatted, e.g. TypeScript enums)
 * @returns {{ code: string, fns: { id: number, name: string, file?: string, line: number, endLine: number, params: string[], async: boolean }[] }}
 * @throws SyntaxError with .line and .column when the source doesn't parse
 */
export function instrument(source, { mode = 'inline', sourceType = 'script', cjs = false, fnBase = 0, file, lineMap } = {}) {
  const L = (n) => (lineMap ? lineMap[n] || n : n);
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType, locations: true, preserveParens: true, allowReturnOutsideFunction: cjs, allowHashBang: true });
  } catch (e) {
    const err = new SyntaxError(e.message.replace(/\s*\(\d+:\d+\)$/, ''));
    err.line = e.loc?.line;
    err.column = e.loc?.column;
    throw err;
  }

  const s = new MagicString(source);
  const fns = [];
  const fnIds = new Map(); // node → id

  // Callbacks run children-first, so for wrappers that share a position, an outer node's
  // opener must go before the inner one's (prependLeft) and its closer after (appendRight).
  const open = (pos, text) => s.prependLeft(pos, text);
  const close = (pos, text) => s.appendRight(pos, text);

  // 1. give every function an id, in source order, so ids match reading order
  const found = [];
  walk.fullAncestor(ast, (node, _st, ancestors) => {
    if (FN.has(node.type) && !node.generator) found.push({ node, name: nameOf(node, ancestors) });
  });
  found.sort((a, b) => a.node.start - b.node.start);
  for (const { node, name } of found) {
    const id = fnBase + fns.length;
    fnIds.set(node, id);
    fns.push({ id, name, ...(file ? { file } : {}), line: L(node.loc.start.line), endLine: L(node.loc.end.line), params: paramNames(node.params), async: !!node.async });
  }

  const enclosingFn = (ancestors) => {
    for (let i = ancestors.length - 2; i >= 0; i--) if (FN.has(ancestors[i].type)) return ancestors[i];
    return null;
  };

  walk.fullAncestor(ast, (node, _st, ancestors) => {
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        if (!fnIds.has(node)) return; // generators are left as they are
        const id = fnIds.get(node);
        const wrap = mode === 'wrap';
        const enter = `const __f=__t.enter(${id},${argsOf(node.params)});` + (wrap ? `return __t.run(__f,${node.async ? 'async ' : ''}()=>{try{` : 'try{');
        const leave = `}catch(__e){__t.err(__f,__e);throw __e}finally{__t.leave(__f)}` + (wrap ? '});' : '');
        if (node.body.type === 'BlockStatement') {
          // keep "use strict" and other directives first, or they stop being directives
          const dirs = node.body.body.filter((st, i, all) => st.directive !== undefined && all.slice(0, i).every((x) => x.directive !== undefined));
          s.appendLeft(dirs.length ? dirs[dirs.length - 1].end : node.body.start + 1, enter);
          s.prependRight(node.body.end - 1, leave);
        } else {
          // concise arrow: x => expr  becomes  x => { ...; return expr }
          open(node.body.start, `{${enter}return __t.ret(__f,(`);
          close(node.body.end, `))${leave}}`);
        }
        return;
      }
      case 'ReturnStatement': {
        const fn = enclosingFn(ancestors);
        if (!node.argument || !fn || !fnIds.has(fn)) return;
        open(node.argument.start, '__t.ret(__f,(');
        close(node.argument.end, '))');
        return;
      }
      case 'VariableDeclarator': {
        if (!node.init || node.id.type !== 'Identifier') return;
        // for (const x of xs) has no init; for (let i = 0; ...) does, and is fine to wrap
        open(node.init.start, `__t.v(${JSON.stringify(node.id.name)},${L(node.loc.start.line)},(`);
        close(node.init.end, '))');
        return;
      }
      case 'AssignmentExpression': {
        const name = srcName(node.left);
        if (!name) return;
        // the whole assignment, so x += 1 reports the new value
        open(node.start, `__t.v(${JSON.stringify(name)},${L(node.loc.start.line)},(`);
        close(node.end, '))');
        return;
      }
      case 'UpdateExpression': {
        if (node.argument.type !== 'Identifier') return;
        const n = node.argument.name;
        // __t.u returns its first argument, so i++ still gives the old value and ++i the new one
        open(node.start, `__t.u(${JSON.stringify(n)},${L(node.loc.start.line)},`);
        close(node.end, `,${n})`);
        return;
      }
    }
  });

  return { code: s.toString(), fns };
}
