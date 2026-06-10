#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const msgPath = process.argv[2] || '.git/COMMIT_EDITMSG';
const msg = fs.readFileSync(msgPath, 'utf-8').trim();

const PATTERN = /^(feat|fix|docs|style|refactor|perf|test|chore|ci|revert|build)(\(.+\))?: .{1,50}/;
const BRANCH_PREFIXES = ['feat/', 'fix/', 'release/', 'hotfix/', 'chore/', 'docs/'];

if (!PATTERN.test(msg)) {
  console.error(`
❌ 提交信息格式错误！

正确格式: <type>(<scope>): <subject>

示例:
  feat(auth): add user login
  fix(cart): resolve item count error
  docs(api): update endpoint description
  chore(deps): update webpack to v5

可选 type: feat, fix, docs, style, refactor, perf, test, chore, ci, revert, build
`);
  process.exit(1);
}

// 检查分支名
const branchFile = path.join(__dirname, '..', '.git', 'HEAD');
if (fs.existsSync(branchFile)) {
  const head = fs.readFileSync(branchFile, 'utf-8').trim();
  const match = head.match(/ref: refs\/heads\/(.+)/);
  if (match) {
    const branch = match[1];
    if (branch !== 'main' && branch !== 'develop') {
      const hasValidPrefix = BRANCH_PREFIXES.some(p => branch.startsWith(p));
      if (!hasValidPrefix) {
        console.warn(`
⚠️  分支名 "${branch}" 不符合规范！

正确格式: <type>/<description>

示例:
  feat/user-auth
  fix/login-redirect
  release/2.0.0
  hotfix/payment-crash
  chore/deps-update
`);
      }
    }
  }
}

console.log('✅ 提交信息格式正确');
