export interface CodeLanguage {
  value: string;
  label: string;
  aliases: string[];
}

export type CodeLanguageLogo =
  | 'javascript'
  | 'typescript'
  | 'html'
  | 'css'
  | 'json'
  | 'bash'
  | 'python'
  | 'java'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'go'
  | 'rust'
  | 'php'
  | 'ruby'
  | 'sql'
  | 'yaml'
  | 'xml'
  | 'markdown'
  | 'dockerfile'
  | 'graphql'
  | 'kotlin'
  | 'swift'
  | 'diff';

export const CODE_LANGUAGES: CodeLanguage[] = [
  { value: 'plaintext', label: 'Plain text', aliases: ['text', 'txt', 'plain'] },
  { value: 'javascript', label: 'JavaScript', aliases: ['js', 'jsx'] },
  { value: 'typescript', label: 'TypeScript', aliases: ['ts', 'tsx'] },
  { value: 'html', label: 'HTML', aliases: ['html', 'htm'] },
  { value: 'css', label: 'CSS', aliases: ['css', 'scss'] },
  { value: 'json', label: 'JSON', aliases: ['json'] },
  { value: 'bash', label: 'Bash', aliases: ['bash', 'sh', 'shell'] },
  { value: 'python', label: 'Python', aliases: ['py', 'python'] },
  { value: 'java', label: 'Java', aliases: ['java'] },
  { value: 'c', label: 'C', aliases: ['c'] },
  { value: 'cpp', label: 'C++', aliases: ['cpp', 'c++'] },
  { value: 'csharp', label: 'C#', aliases: ['cs', 'csharp', 'c#'] },
  { value: 'go', label: 'Go', aliases: ['go', 'golang'] },
  { value: 'rust', label: 'Rust', aliases: ['rust', 'rs'] },
  { value: 'php', label: 'PHP', aliases: ['php'] },
  { value: 'ruby', label: 'Ruby', aliases: ['rb', 'ruby'] },
  { value: 'sql', label: 'SQL', aliases: ['sql'] },
  { value: 'yaml', label: 'YAML', aliases: ['yml', 'yaml'] },
  { value: 'xml', label: 'XML', aliases: ['xml'] },
  { value: 'markdown', label: 'Markdown', aliases: ['md', 'markdown'] },
  { value: 'dockerfile', label: 'Dockerfile', aliases: ['docker', 'dockerfile'] },
  { value: 'graphql', label: 'GraphQL', aliases: ['graphql', 'gql'] },
  { value: 'kotlin', label: 'Kotlin', aliases: ['kt', 'kotlin'] },
  { value: 'swift', label: 'Swift', aliases: ['swift'] },
  { value: 'diff', label: 'Diff', aliases: ['diff', 'patch'] },
];

export function normalizeCodeLanguage(value: unknown): string {
  const clean = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const found = CODE_LANGUAGES.find((language) =>
    language.value === clean || language.aliases.includes(clean),
  );
  return found?.value || 'plaintext';
}

export function codeLanguageInfo(value: unknown): CodeLanguage {
  const normalized = normalizeCodeLanguage(value);
  return CODE_LANGUAGES.find((language) => language.value === normalized) || CODE_LANGUAGES[0];
}

export function codeLanguageBadge(value: unknown): string {
  const normalized = normalizeCodeLanguage(value);
  const badges: Record<string, string> = {
    plaintext: 'TXT',
    javascript: 'JS',
    typescript: 'TS',
    html: 'HTML',
    css: 'CSS',
    json: 'JSON',
    bash: 'SH',
    python: 'PY',
    java: 'JAVA',
    c: 'C',
    cpp: 'C++',
    csharp: 'C#',
    go: 'GO',
    rust: 'RS',
    php: 'PHP',
    ruby: 'RB',
    sql: 'SQL',
    yaml: 'YML',
    xml: 'XML',
    markdown: 'MD',
    dockerfile: 'DOC',
    graphql: 'GQL',
    kotlin: 'KT',
    swift: 'SWIFT',
    diff: 'DIFF',
  };
  return badges[normalized] || 'TXT';
}

export function buildCodeFence(language: string, code: string): string {
  const normalized = normalizeCodeLanguage(language);
  const cleanCode = code.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const longestBacktickRun = Math.max(0, ...Array.from(cleanCode.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longestBacktickRun + 1));
  const fenceLanguage = normalized === 'plaintext' ? '' : normalized;
  return `${fence}${fenceLanguage}\n${cleanCode}\n${fence}`;
}

export function detectCodeLanguage(code: unknown): string {
  const text = typeof code === 'string' ? code.replace(/\r\n?/g, '\n').trim() : '';
  if (!text) return 'plaintext';

  if (/^#!\/.*\b(?:ba)?sh\b/m.test(text) || /^\s*(?:export\s+\w+=|(?:sudo\s+)?(?:apt|dnf|yum|brew|npm|yarn|pnpm|docker|cd|chmod|chown)\b)/m.test(text)) {
    return 'bash';
  }
  if (/^(?:FROM|RUN|CMD|ENTRYPOINT|COPY|ADD|ENV|WORKDIR)\b/m.test(text)) return 'dockerfile';
  if (/^diff --git |^@@ |^\+\+\+ |^--- /m.test(text)) return 'diff';
  if (/^(?:query|mutation|subscription)\b[\s\S]*\{|\b(?:type|fragment)\s+\w+\s*(?:\{|=)/m.test(text)) return 'graphql';
  if (/^\s*<!doctype html|^\s*<html\b|^\s*<[a-z][\s\S]*>/i.test(text) && /<\/?[a-z][^>]*>/i.test(text)) return 'html';
  if (/^---\s*$|^[\w.-]+:\s*(?:[^#\n]+)?$/m.test(text) && !/[;{}]/.test(text)) return 'yaml';
  if (/^\s*<\?xml\b|^\s*<[a-z_:][^>]*>/i.test(text) && /<\/[a-z_:][^>]*>\s*$/.test(text)) return 'xml';
  if (/^\s*\{[\s\S]*\}\s*$/.test(text)) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {
      // JavaScript object literals and TypeScript blocks share this shape.
    }
  }
  if (/^\s*(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|DATABASE)|WITH\b)[\s\S]*\b(?:FROM|WHERE|VALUES|TABLE|SELECT)\b/im.test(text)) return 'sql';
  if (/^<\?(?:php\b)|<\?=/i.test(text) || /->(?:\w+|\{)/.test(text) && /\$\w+/.test(text)) return 'php';
  if (/^\s*(?:def\s+\w+\s*\(|(?:from|import)\s+[a-zA-Z_.]+(?:\s+import|\s*$)|\bprint\s*\(|\b(?:True|False|None)\b)/m.test(text)) return 'python';
  if (/^\s*(?:package\s+\w+|import\s+(?:java|javax)\b|public\s+(?:class|interface)\s+)/m.test(text)) return 'java';
  if (/^\s*(?:using\s+System(?:\.[\w]+)*;|namespace\s+\w+|public\s+(?:sealed\s+)?(?:class|record)\s+)/m.test(text)) return 'csharp';
  if (/^\s*package\s+\w+\s*$|^\s*import\s+(?:\([\s\S]*?\)|[\"`][^\"`]+[\"`])|^func\s+\w+\s*\(/m.test(text)) return 'go';
  if (/^\s*(?:#!\[|use\s+(?:std|crate|tokio)|fn\s+\w+\s*\(|pub\s+fn\s+\w+\s*\(|impl\s+\w+)/m.test(text)) return 'rust';
  if (/^\s*#include\b|^\b(?:int|void)\s+\w+\s*\([^)]*\)\s*\{/m.test(text)) {
    return /std::|template\s*</.test(text) ? 'cpp' : 'c';
  }
  if (/^\s*(?:interface\s+\w+|type\s+\w+\s*=|enum\s+\w+|:\s*(?:string|number|boolean|unknown)\b|<(?:[A-Z]\w*(?:\s+[^>]*)?>))/m.test(text)) return 'typescript';
  if (/^\s*(?:import\s+.+(?:from\s+['"`]|['"`];?$)|export\s+(?:default\s+)?(?:class|function|const|let|var)|(?:const|let|var)\s+\w+\s*=|function\s+\w+\s*\(|=>|\b(?:console)\.\w+\()/m.test(text)) return 'javascript';
  if (/^\s*(?:@[\w-]+|[.#][\w-][^{]*\{[^}]*:)/m.test(text) || /(?:^|\n)\s*[a-z-]+\s*:\s*[^;{]+;/m.test(text)) return 'css';
  if (/^#{1,6}\s|\[[^\]]+\]\([^)]+\)|^\s*[-*]\s+\S/m.test(text)) return 'markdown';
  return 'plaintext';
}
