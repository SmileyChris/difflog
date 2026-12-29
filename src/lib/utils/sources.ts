/**
 * Where to look for news about each thing a profile can track.
 * Shared by the browser, the CLI and /api/feeds.
 */
import type { ResolvedMapping } from '../types/sync';

export interface TrackedItems {
  languages?: string[];
  frameworks?: string[];
  tools?: string[];
  topics?: string[];
  resolvedMappings?: Record<string, ResolvedMapping>;
}

interface Source {
  lobsters?: string[];
  devto?: string[];
  /** An endoflife.date product, or a GitHub `owner/repo` for things it doesn't list */
  release?: string;
  /** `ecosystem:package`, as named in GitHub's advisory database */
  packages?: string[];
}

/** Every built-in choice in constants.ts has an entry here. */
const SOURCES: Record<string, Source> = {
  // Languages
  JavaScript: { lobsters: ['javascript'], devto: ['javascript'] },
  TypeScript: { lobsters: ['javascript'], devto: ['typescript'], release: 'microsoft/TypeScript' },
  Python: { lobsters: ['python'], devto: ['python'], release: 'python' },
  Rust: { lobsters: ['rust'], devto: ['rust'], release: 'rust' },
  Go: { lobsters: ['go'], devto: ['go'], release: 'go' },
  Java: { lobsters: ['java'], devto: ['java'], release: 'oracle-jdk' },
  'C#': { lobsters: ['dotnet'], devto: ['csharp'], release: 'dotnet' },
  'C++': { lobsters: ['c++'], devto: ['cpp'] },
  C: { lobsters: ['c'], devto: ['c'] },
  Ruby: { lobsters: ['ruby'], devto: ['ruby'], release: 'ruby' },
  PHP: { lobsters: ['php'], devto: ['php'], release: 'php' },
  Swift: { lobsters: ['swift'], devto: ['swift'], release: 'swiftlang/swift' },
  Kotlin: { lobsters: ['kotlin'], devto: ['kotlin'], release: 'kotlin' },
  Scala: { lobsters: ['scala'], devto: ['scala'], release: 'scala' },
  Elixir: { lobsters: ['elixir'], devto: ['elixir'], release: 'elixir' },
  Haskell: { lobsters: ['haskell'], devto: ['haskell'], release: 'ghc' },
  Zig: { lobsters: ['zig'], devto: ['zig'], release: 'ziglang/zig' },
  Clojure: { lobsters: ['clojure'], devto: ['clojure'], release: 'clojure/clojure' },

  // Frameworks
  React: { lobsters: ['javascript'], devto: ['react'], release: 'react', packages: ['npm:react', 'npm:react-server-dom-webpack'] },
  Vue: { lobsters: ['javascript'], devto: ['vue'], release: 'vue', packages: ['npm:vue'] },
  Angular: { lobsters: ['javascript'], devto: ['angular'], release: 'angular', packages: ['npm:@angular/core', 'npm:@angular/common'] },
  Svelte: { lobsters: ['javascript'], devto: ['svelte'], release: 'svelte', packages: ['npm:svelte', 'npm:@sveltejs/kit'] },
  'Next.js': { lobsters: ['javascript'], devto: ['nextjs'], release: 'nextjs', packages: ['npm:next'] },
  Nuxt: { lobsters: ['javascript'], devto: ['nuxt'], release: 'nuxt', packages: ['npm:nuxt'] },
  'Node.js': { lobsters: ['nodejs'], devto: ['node'], release: 'nodejs' },
  Deno: { lobsters: ['nodejs'], devto: ['deno'], release: 'deno' },
  Bun: { lobsters: ['nodejs'], devto: ['bunjs'], release: 'bun' },
  Express: { lobsters: ['nodejs'], devto: ['express'], release: 'express', packages: ['npm:express'] },
  Django: { lobsters: ['python'], devto: ['django'], release: 'django', packages: ['pip:django'] },
  Flask: { lobsters: ['python'], devto: ['flask'], release: 'pallets/flask', packages: ['pip:flask'] },
  FastAPI: { lobsters: ['python'], devto: ['fastapi'], release: 'fastapi/fastapi', packages: ['pip:fastapi', 'pip:starlette'] },
  Rails: { lobsters: ['ruby'], devto: ['rails'], release: 'rails', packages: ['rubygems:rails', 'rubygems:actionpack', 'rubygems:activerecord'] },
  Spring: { lobsters: ['java'], devto: ['spring'], release: 'spring-boot', packages: ['maven:org.springframework.boot:spring-boot', 'maven:org.springframework:spring-core'] },
  '.NET': { lobsters: ['dotnet'], devto: ['dotnet'], release: 'dotnet' },
  Laravel: { lobsters: ['php'], devto: ['laravel'], release: 'laravel', packages: ['composer:laravel/framework'] },
  Phoenix: { lobsters: ['elixir'], devto: ['phoenix'], release: 'phoenix-framework', packages: ['erlang:phoenix'] },
  Tauri: { lobsters: ['rust'], devto: ['tauri'], release: 'tauri-apps/tauri', packages: ['rust:tauri'] },
  Electron: { lobsters: ['javascript'], devto: ['electron'], release: 'electron', packages: ['npm:electron'] },

  // Tools
  Docker: { lobsters: ['virtualization'], devto: ['docker'], release: 'docker-engine', packages: ['go:github.com/docker/docker'] },
  Kubernetes: { lobsters: ['devops'], devto: ['kubernetes'], release: 'kubernetes', packages: ['go:k8s.io/kubernetes'] },
  Terraform: { lobsters: ['devops'], devto: ['terraform'], release: 'terraform' },
  AWS: { lobsters: ['devops'], devto: ['aws'] },
  GCP: { lobsters: ['devops'], devto: ['googlecloud'] },
  Azure: { lobsters: ['devops'], devto: ['azure'] },
  Vercel: { devto: ['vercel'] },
  Cloudflare: { devto: ['cloudflare'] },
  'GitHub Actions': { lobsters: ['vcs'], devto: ['githubactions'] },
  'GitLab CI': { lobsters: ['vcs'], devto: ['gitlab'], release: 'gitlab' },
  Jenkins: { lobsters: ['devops'], devto: ['jenkins'], release: 'jenkins', packages: ['maven:org.jenkins-ci.main:jenkins-core'] },
  Ansible: { lobsters: ['devops'], devto: ['ansible'], release: 'ansible-core', packages: ['pip:ansible-core'] },
  Prometheus: { lobsters: ['devops'], devto: ['prometheus'], release: 'prometheus', packages: ['go:github.com/prometheus/prometheus'] },
  Grafana: { lobsters: ['devops'], devto: ['grafana'], release: 'grafana', packages: ['go:github.com/grafana/grafana'] },
  Redis: { lobsters: ['databases'], devto: ['redis'], release: 'redis' },
  PostgreSQL: { lobsters: ['databases'], devto: ['postgres'], release: 'postgresql' },
  MongoDB: { lobsters: ['databases'], devto: ['mongodb'], release: 'mongodb' },
  SQLite: { lobsters: ['databases'], devto: ['sqlite'], release: 'sqlite' },

  // Topics
  'AI/ML & LLMs': { lobsters: ['ai', 'ml'], devto: ['ai', 'machinelearning'] },
  'DevOps & Platform': { lobsters: ['devops'], devto: ['devops'] },
  'Security & Privacy': { lobsters: ['security', 'privacy'], devto: ['security'] },
  'Web Performance': { lobsters: ['web', 'performance'], devto: ['webperf', 'performance'] },
  'Open Source': { devto: ['opensource'] },
  'Startups & Funding': { devto: ['startup'] },
  'Career & Jobs': { lobsters: ['job'], devto: ['career'] },
  'System Design': { lobsters: ['distributed', 'scaling'], devto: ['systemdesign', 'architecture'] },
  'Mobile Dev': { lobsters: ['mobile', 'ios', 'android'], devto: ['mobile'] },
  'Game Dev': { lobsters: ['games'], devto: ['gamedev'] },
  'Data Engineering': { lobsters: ['databases'], devto: ['dataengineering'] },
  'Blockchain/Web3': { lobsters: ['merkle-trees'], devto: ['web3'] },
  'Edge Computing': { devto: ['serverless'] },
  'Developer Tools': { lobsters: ['editors', 'vcs'], devto: ['tooling'] }
};

/** Lobste.rs tags worth following. One unknown tag makes its combined listing a 404. */
export const LOBSTERS_TAGS = (
  'ai ml android apl api assembly browsers c c++ clojure compilers concatenative cryptography css databases debugging ' +
  'devops distributed dotnet editors elixir elm emacs erlang formalmethods fortran freebsd games gleam go graphics ' +
  'hardware haskell ios java javascript kotlin linux lisp lua mac mobile networking nix nodejs openbsd perl performance ' +
  'php plt privacy programming python release ruby rust scala scaling security swift systemd testing unix vcs ' +
  'video vim virtualization vscode wasm web windows zig job merkle-trees'
).split(' ');

export function hasSource(item: string): boolean {
  return Object.hasOwn(SOURCES, item);
}

/** Take turns between lists, so that a cap at the end doesn't drop a whole category. */
export function interleave<T>(lists: T[][]): T[] {
  const result = new Set<T>();
  for (let i = 0; i < Math.max(0, ...lists.map(l => l.length)); i++) {
    for (const list of lists) if (i < list.length) result.add(list[i]);
  }
  return [...result];
}

export interface FeedSources {
  lobstersTags: string[];
  devtoTags: string[];
  /** Item name and where its releases are listed */
  releases: { name: string; from: string }[];
  packages: string[];
}

/** Everything to fetch for a profile, most relevant first. */
export function getFeedSources(profile: TrackedItems): FeedSources {
  const items = interleave([
    profile.languages ?? [], profile.frameworks ?? [], profile.tools ?? [], profile.topics ?? []
  ]);
  const sources = items.map((name): [string, Source] => {
    const custom = profile.resolvedMappings?.[name];
    return [name, hasSource(name) ? SOURCES[name] : {
      lobsters: custom?.lobstersTags,
      devto: custom?.devtoTags,
      release: custom?.githubRepo || undefined
    }];
  });

  const releases = new Map<string, string>();
  for (const [name, { release }] of sources) {
    if (release && !releases.has(release)) releases.set(release, name);
  }

  return {
    lobstersTags: interleave(sources.map(([, s]) => s.lobsters ?? [])).filter(t => LOBSTERS_TAGS.includes(t)),
    devtoTags: interleave(sources.map(([, s]) => s.devto ?? [])),
    releases: [...releases].map(([from, name]) => ({ from, name })),
    packages: sources.flatMap(([, s]) => s.packages ?? [])
  };
}
