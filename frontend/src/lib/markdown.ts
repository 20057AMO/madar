/**
 * markdown.ts
 * Madar — Shared markdown rendering for chat surfaces (Agents, project Chat).
 * marked → HTML, then whitelist-sanitized so model output can never inject markup.
 */
import { marked } from 'marked';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import graphql from 'highlight.js/lib/languages/graphql';
import kotlin from 'highlight.js/lib/languages/kotlin';
import swift from 'highlight.js/lib/languages/swift';
import diff from 'highlight.js/lib/languages/diff';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('json', json);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('python', python);
hljs.registerLanguage('java', java);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('go', go);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('php', php);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('graphql', graphql);
hljs.registerLanguage('kotlin', kotlin);
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('diff', diff);

const SAFE_CODE_LANGUAGE = new Set([
  'plaintext', 'javascript', 'typescript', 'html', 'css', 'json', 'bash', 'python',
  'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'php', 'ruby', 'sql', 'yaml', 'xml',
  'markdown', 'dockerfile', 'graphql', 'kotlin', 'swift', 'diff',
]);

marked.use({
  renderer: {
    code({ text, lang }: { text: string; lang?: string }) {
      const rawLanguage = String(lang || '').trim().toLowerCase();
      const language = SAFE_CODE_LANGUAGE.has(rawLanguage) ? rawLanguage : 'plaintext';
      let highlighted: string;
      if (language === 'plaintext') {
        highlighted = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      } else {
        highlighted = hljs.highlight(text, { language }).value;
      }
      return `<pre class="tchat-code-block"><code class="language-${language} hljs">${highlighted}</code></pre>`;
    },
  },
});

export function sanitizeHtml(html: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const ALLOWED = new Set(['P', 'BR', 'STRONG', 'EM', 'B', 'I', 'U', 'S', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'SPAN', 'A', 'DIV', 'KBD']);
  const ALLOWED_ATTR: Record<string, Set<string>> = { A: new Set(['href', 'title']), CODE: new Set(['class']), SPAN: new Set(['class']), TD: new Set(['align']), TH: new Set(['align']), DIV: new Set(['class']), PRE: new Set(['class']) };
  function walk(node: ChildNode): string {
    if (node.nodeType === 3) {
      return (node.textContent || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    if (node.nodeType !== 1) return '';
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (!ALLOWED.has(tag)) {
      return (el.textContent || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    const allowedAttrs = ALLOWED_ATTR[tag] || new Set<string>();
    let attrs = '';
    for (const a of Array.from(el.attributes)) {
      if (allowedAttrs.has(a.name)) {
        if (a.name === 'class') {
          if (tag === 'PRE' && a.value !== 'tchat-code-block') continue;
          if (tag === 'CODE' && !/^(?:hljs|language-[a-z0-9-]+(?: hljs)?|hljs [a-z0-9-]+)$/.test(a.value)) continue;
          if (tag === 'SPAN' && !/^hljs-[a-z0-9-]+$/.test(a.value)) continue;
        }
        if (tag === 'A' && a.name === 'href') {
          // Browsers strip tab/newline/CR (and other control chars) out of URLs
          // before scheme resolution, so "java\tscript:" would slip past a naive
          // prefix check. Whitelist safe schemes instead of blacklisting bad ones.
          const v = a.value.replace(/[\x00-\x20\x7f]/g, '').toLowerCase();
          if (!(/^(https?:|mailto:)/.test(v) || v.startsWith('#') || v.startsWith('/'))) continue;
        }
        attrs += ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
      }
    }
    const inner = Array.from(el.childNodes).map(walk).join('');
    if (tag === 'HR' || tag === 'BR') return `<${tag.toLowerCase()}${attrs}/>`;
    return `<${tag.toLowerCase()}${attrs}>${inner}</${tag.toLowerCase()}>`;
  }
  return Array.from(tmp.childNodes).map(walk).join('');
}

export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { gfm: true, breaks: true });
  return sanitizeHtml(typeof html === 'string' ? html : src);
}

/**
 * Team Chat only — the sanitized renderMarkdown output is post-processed by a
 * DOM walk that wraps @username mentions in <span class="tchat-mention">.
 * Mentions inside code-like containers (CODE/PRE/KBD) or links (A) stay literal.
 */
function decorateMentionsInText(seed: Text): void {
  const MENTION_RE = /(^|\s)@([\p{L}\p{N}][\p{L}\p{N}._-]{1,49})/gu;
  let node: Text | null = seed;
  while (node) {
    const text = node.textContent || '';
    MENTION_RE.lastIndex = 0;
    const m = MENTION_RE.exec(text);
    if (!m) break;
    const at = m.index + m[1].length;      // position of '@'
    const len = 1 + m[2].length;           // '@' + name
    const tail = node.splitText(at);       // tail starts at '@'
    const suffix = tail.splitText(len);    // rest after the mention
    const span = document.createElement('span');
    span.className = 'tchat-mention';
    tail.parentNode!.insertBefore(span, tail);
    span.appendChild(tail);
    node = suffix;
  }
}

function walkMentions(node: Node): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      decorateMentionsInText(child as Text);
    } else if (child.nodeType === 1) {
      const tag = (child as HTMLElement).tagName;
      if (tag === 'CODE' || tag === 'PRE' || tag === 'KBD' || tag === 'A') continue;
      walkMentions(child);
    }
  }
}

export function applyMentions(html: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  walkMentions(tmp);
  return tmp.innerHTML;
}

export function renderTeamMarkdown(src: string): string {
  const html = applyMentions(renderMarkdown(src));
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  for (const h of tmp.querySelectorAll('h1,h2,h3,h4,h5,h6') as NodeListOf<HTMLElement>) {
    const cls = h.tagName.toLowerCase();
    const div = document.createElement('div');
    div.className = 'tchat-md-h ' + cls;
    while (h.firstChild) div.appendChild(h.firstChild);
    h.replaceWith(div);
  }
  return tmp.innerHTML;
}
