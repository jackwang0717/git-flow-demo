# Git Flow 工作流规范

## 适用场景

- 小团队 (1-3人) 协作开发
- 季度/版本发布节奏
- GitHub 代码托管平台

---

## 一、分支策略

### 长期分支

| 分支 | 用途 | 保护 | 部署 |
|------|------|------|------|
| `main` | 生产环境代码，永远可部署 | 禁止直接推送，必须通过 PR | 自动部署到生产 |
| `develop` | 开发集成分支，日常开发基础 | 禁止直接推送，必须通过 PR | 部署到测试环境 |

### 短期分支（用完即删）

| 前缀 | 用途 | 从哪创建 | 合并回 | 生命周期 |
|------|------|----------|--------|----------|
| `feat/` | 新功能开发 | `develop` | `develop` | 1-5 天 |
| `fix/` | 非紧急 Bug 修复 | `develop` | `develop` | 1-3 天 |
| `release/` | 版本发布准备 | `develop` | `main` + `develop` | 3-7 天 |
| `hotfix/` | 生产环境紧急修复 | `main` | `main` + `develop` | 0-1 天 |
| `chore/` | 杂项（依赖更新、重构等） | `develop` | `develop` | 1-2 天 |

### 分支命名规范

```
<类型>/<简短描述>-<Issue编号>

示例：
feat/user-auth-102
fix/login-redirect-105
release/2.0.0
hotfix/payment-crash-110
chore/deps-update
```

---

## 二、提交规范 (Conventional Commits)

### 格式

```
<type>(<scope>): <subject>

<body>

<footer>
```

### Type 列表

| Type | 说明 | 示例 |
|------|------|------|
| `feat` | 新功能 | `feat(auth): add user login` |
| `fix` | Bug 修复 | `fix(cart): resolve item count error` |
| `docs` | 文档变更 | `docs(api): update endpoint description` |
| `style` | 代码格式（不影响逻辑） | `style(header): fix indentation` |
| `refactor` | 重构（不新增功能/修复Bug） | `refactor(utils): extract date helper` |
| `perf` | 性能优化 | `perf(list): virtual scroll` |
| `test` | 测试相关 | `test(auth): add login unit tests` |
| `chore` | 构建/工具/依赖 | `chore(deps): update webpack to v5` |
| `ci` | CI 配置 | `ci(github): add lint workflow` |

### Scope（可选）

模块名或影响范围，如 `auth`, `cart`, `api`, `ui`, `deps`

### 规则

1. **subject 不超过 50 字符**，用中文或英文均可，但不要混用
2. **subject 不加句号**
3. **body 每行不超过 72 字符**
4. **一个提交只做一件事** — 原子提交，方便回滚和 bisect
5. **Breaking Change** 在 footer 用 `BREAKING CHANGE:` 标注

---

## 三、工作流程

### 3.1 日常功能开发

```bash
# 1. 拉取最新 develop
git fetch origin
git checkout develop
git pull origin develop

# 2. 创建功能分支
git checkout -b feat/user-auth origin/develop

# 3. 开发 & 提交（多次原子提交）
git add .
git commit -m "feat(auth): add login form component"
git commit -m "feat(auth): connect login API"
git commit -m "feat(auth): add form validation"

# 4. 开发完成后，rebase 最新 develop
git fetch origin
git rebase origin/develop

# 5. 推送到 GitHub
git push origin feat/user-auth

# 6. 创建 PR → develop，等待 Review
```

### 3.2 版本发布

```bash
# 1. 从 develop 创建 release 分支
git checkout -b release/2.0.0 origin/develop

# 2. 只做 Bug 修复和版本号更新，不加新功能
git commit -m "chore(release): bump version to 2.0.0"
git commit -m "fix(ui): fix layout on mobile"

# 3. 测试通过后，合并到 main
git checkout main
git merge --no-ff release/2.0.0
git tag -a v2.0.0 -m "Release v2.0.0"

# 4. 回合到 develop（保持 bug 修复同步）
git checkout develop
git merge --no-ff release/2.0.0

# 5. 删除 release 分支
git branch -d release/2.0.0
git push origin --delete release/2.0.0
```

### 3.3 紧急修复

```bash
# 1. 从 main 创建 hotfix 分支
git checkout -b hotfix/payment-crash origin/main

# 2. 修复 & 提交
git commit -m "fix(payment): handle null response"

# 3. 合并到 main
git checkout main
git merge --no-ff hotfix/payment-crash
git tag -a v2.0.1 -m "Hotfix v2.0.1"

# 4. 同步到 develop
git checkout develop
git merge --no-ff hotfix/payment-crash

# 5. 删除 hotfix 分支
git branch -d hotfix/payment-crash
```

---

## 四、PR (Pull Request) 规范

### PR 标题格式

```
<type>(<scope>): <description> (#issue-number)
```

### PR 描述模板

见 `.github/pull_request_template.md`

### Review 规则

1. **所有 PR 至少 1 人 Review** 才能合并
2. **CI 检查全部通过** 才能合并
3. **Squash and Merge** 到 develop（保持历史整洁）
4. **合并后立即删除分支**

### 禁止事项

- ❌ 禁止直接推送到 `main` 或 `develop`
- ❌ 禁止 force push 到共享分支（用 `--force-with-lease` 代替 `--force`）
- ❌ 禁止在 `release/` 分支添加新功能
- ❌ 禁止合并未通过 CI 的 PR

---

## 五、版本号规范 (SemVer)

```
MAJOR.MINOR.PATCH

示例：2.1.3
- MAJOR: 不兼容的 API 变更
- MINOR: 向下兼容的功能新增
- PATCH: 向下兼容的 Bug 修复
```

### Tag 命名

```
v2.0.0     正式发布
v2.1.0-beta.1  预发布版本
```

---

## 六、GitHub 仓库配置清单

### Branch Protection Rules

**`main` 分支：**
- [x] Require a pull request before merging
- [x] Require approvals (1)
- [x] Require status checks to pass
- [x] Require branches to be up to date before merging
- [x] Require linear history
- [x] Do not allow force pushes
- [x] Do not allow deletions

**`develop` 分支：**
- [x] Require a pull request before merging
- [x] Require approvals (1)
- [x] Require status checks to pass
- [x] Do not allow force pushes

### 推荐启用

- GitHub Actions CI（lint + test）
- Dependabot 自动依赖更新
- CODEOWNERS 文件指定 Review 责任人
