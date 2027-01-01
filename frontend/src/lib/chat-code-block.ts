export interface CodeLanguage {
  value: string;
  label: string;
  aliases: string[];
}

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
