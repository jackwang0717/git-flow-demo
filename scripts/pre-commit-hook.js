#!/usr/bin/env node

const BRANCH_PREFIXES = ['feat/', 'fix/', 'release/', 'hotfix/', 'chore/', 'docs/'];
const PROTECTED = ['main', 'develop'];

const branch = require('child_process')
  .execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf-8' })
  .trim();

if (PROTECTED.includes(branch)) {
  console.error(`
❌ 禁止直接在 ${branch} 分支上提交！

请创建功能分支:
  git checkout -b feat/your-feature origin/${branch}
`);
  process.exit(1);
}

const hasValidPrefix = BRANCH_PREFIXES.some(p => branch.startsWith(p));
if (!hasValidPrefix) {
  console.warn(`
⚠️  分支名 "${branch}" 不符合规范！

正确格式: <type>/<description>

示例: feat/user-auth, fix/login-bug, release/2.0.0, hotfix/crash-fix
`);
}

process.exit(0);
