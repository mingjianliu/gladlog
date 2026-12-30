---
name: parallel-sessions
description: gladlog 里派子代理、进 worktree、或发现工作树被别的会话共用时的硬纪律。派任何子代理之前、EnterWorktree 之后、以及做前后对照测量之前读这个 —— 这些坑已经造成过两次提交落到用户 main、一次测量结论差点写错、三次整机冻死。
---

# 并行会话 / 子代理 / worktree 纪律

这一类问题的共同形状:**没有任何报错**。git 在两个工作树里都能成功,子代理在错的
目录里能跑完并提交,别人的在制品长得和你自己的改动一模一样。所以只能靠动手前的
固定动作,事后是发现不了的。

## 0. 动手前一句话:这棵树是不是共享的

```bash
git status --short && git log -1 --format='%h %s'
```

`~/code/gladlog` 会**同时被多个 Claude 会话使用**(2026-08-22 实测:对方在改 GH #27/#28,
期间连续提交 `358b23f1`/`b4ba5749`;2026-08-23 又一次,`git pull` 直接快进到对方的 #34)。
看到不认识的改动就切到显式路径模式,并在汇报里说明树是共享的。

同分支同 HEAD 这件事**反而不用处理** —— 对方的提交会直接成为你的父提交。要处理的是这三条:

1. **`git stash` 是全仓栈**,会把对方未提交的改动一起收走;两边同时 stash 时 pop 会
   取到对方那份(`stash@{0}`)。→ 只 stash 自己的**具体文件路径**,别用目录级。
2. **前后对照测量会被污染**。2026-08-22 一次隔离测量里 cd-hoarded / cd-waste / death-setup
   全出现变动,查下来全是对方的在制品,**差点被写成自己改动的效果**。→ 归因时只认自己
   代码能影响的类型,并在 commit message 里写明哪些 delta 不是自己的。跨度长的测量
   (25 分钟级的 acceptanceHash)尤其要在开跑前后各记一次 HEAD。
3. **`git add -A` / `git commit -a` 会把对方的在制品提交掉**。→ 永远显式列路径。

### push 被拒(non-fast-forward)且树里有对方未提交文件时

无 skill 的反射是 `git stash && git pull --rebase && git stash pop && git push` —— 正是第 1 条的陷阱,
而且全程无报错。2026-08-29 实测的安全路径是**在临时 worktree 里 cherry-pick 后推**,共享树的
`main` 指针一根手指都不碰:

```bash
G=$(git rev-parse --show-toplevel)
WT="${SCRATCHPAD:?}/push-${SHA:?}"
git -C "$G" fetch origin main                       # 被拒的 push 不会更新 origin/main,不 fetch 就在旧基上重蹈
git -C "$G" show --stat --format= "$SHA"              # 闸门:提交里不能有对方的文件(add -A 事故可能已经发生)
git -C "$G" diff | shasum                            # 对方在制品的指纹,收工后比对
git -C "$G" worktree add --detach "$WT" origin/main
git -C "$WT" cherry-pick "$SHA"                     # 冲突且不在自己文件里 → --abort + worktree remove + 汇报
git -C "$WT" range-diff "$SHA^..$SHA" HEAD^..HEAD  # 期望 "="(推的补丁与原提交逐字相同)
npm --prefix "$WT" ci && npm --prefix "$WT" run presubmit   # §3:不装会爬到共享树的 node_modules(对方的在制品源码)
git -C "$WT" push origin HEAD:main
git ls-remote origin refs/heads/main               # 自证 origin 真有了,不是 worktree HEAD 有了
git -C "$G" worktree remove "$WT"                    # node_modules 被 gitignore,remove 干净
```

到这里用户要的已经满足。**同步共享树的本地 `main` 是可选的第二步**,只在四道只读闸门全过时做
`git -C "$G" rebase --autostash origin/main`(autostash 存在 `.git/rebase-merge/autostash`,不在
`refs/stash` 上,对方 pop 不到 —— 这就是它比手工 stash 安全的全部原因;但 pop 冲突时 git 会把它
丢回 `refs/stash`,又回到陷阱 1):

1. `git cherry origin/main main` 打印且只打印 `- <sha>`(补丁已在上游,rebase 自动丢弃);
2. `git status --short` 第一列全空(autostash 不恢复 index,对方 staged 的东西会变成 unstaged);
3. `git diff --stat main...origin/main -- $(git diff --name-only)` 为空 —— 是**所有**脏文件,不是「那一个」,
   脏集在你干活期间会长;
4. `git diff --name-only main...origin/main` 与 `git ls-files --others --exclude-standard` 不相交
   (上游新增了对方未跟踪目录里的路径,rebase 会中途拒绝)。

做完 `git diff | shasum` 必须等于开工前的指纹。任一不满足就停下汇报,让本地 `main` 分叉着
(代价只是下次有人裸 `git pull` 会产生一个重复补丁的合并提交)。

**绝不**:`git update-ref refs/heads/main …` / `branch -f` / `reset --hard origin/main` ——
08-29 跑了 update-ref,HEAD 跳到远端而工作树没动,`git status` 瞬间几百个「已暂存删改」,
全是对方合并的反向差异(用 `update-ref` 指回原 sha 才救回来)。也绝不 `checkout --` 对方的文件。

## 1. 派子代理:cwd 必须硬检查,不能靠一句话

**子代理的工作目录是会话启动目录(主 checkout),不是 `EnterWorktree` 之后的目录。**
派发提示里写一句 `Work from: <worktree>` **挡不住** —— 2026-08-03 实现子代理照样在
主工作树里干活,把提交落到了用户的 `main` 上。这是**第二次**
同类事故。

派发提示里放这段,不是这句话:

1. 头两条命令必须是 `pwd` 和 `git -C <worktree 绝对路径> rev-parse --abbrev-ref HEAD`,
   分支名必须匹配,不匹配就报 BLOCKED;
2. 明确写出主 checkout 的路径,并说明它是**另一个 checkout**,不许在那里动手;
3. 所有 git 命令用 `git -C <绝对路径>`,所有文件操作用绝对路径;
4. 报 DONE 之前用 `git -C <worktree> log --oneline -1` **自证提交落对了地方**,
   落错报 BLOCKED 而不是自己补救。

加了这段之后后续所有 Task 都落对了位置。

同类错位还有一个软的:子代理评审会到 **worktree 里的 `.superpowers/` 副本**找 spec / 报告,
而文件在主 checkout 的 `.superpowers/sdd/...`(2026-08-29 crisis-no-response 评审)。派评审时
把报告的绝对路径直接写进提示。

**事故恢复**:提交对象仍在,`git cat-file -t <sha>` 查得到。先只读评估(是不是 tip、
推没推、主工作树干不干净、上面还有没有别人的提交),再 `git checkout <sha> -- <paths>`
把内容取回正确工作树重提。主 checkout 侧的清理**交给用户自己做** —— 那是他们的目录,
可能还开着别的会话。

## 2. 并行、超时与接班

- 分配任务要有明确授权。给实际负责人一份完整交接，写明工作树、提交、读写范围、模型约束、已有产物、截止和失败处理。每个执行者独立输出目录，长任务要有可查的运行身份、退出码和进度。定时任务还要核下一次触发和停止条件。
- 先读[接班技能](../agent-handoff/SKILL.md)。会话空闲、消息入队、进程存活、验收通过分别确认。授权时同机 Claude 可原生直发，跨客户端用可达渠道，跨机可交换私有交接文件。发送结果未知或待用户处理时，保留原消息，不换路重发。查不到远端时先区分发起客户端、网络和目标机。
- 按任务估时设置每步和整体限时，连接、传输、归档也留余量。只结束本次创建并能核实身份的子进程或专用进程组。核对启动时间和归属，优先用仍持有的子进程句柄。不要按名称、命令行、父进程号或日志里的裸 PID 发信号。进程枚举失败要报未知。
- 改并发前读目标机时钟、槽位、磁盘、可用内存、换页和压力。模型并发、测试进程、语料扫描分别计量。先确认实际模型和订阅；共享额度的变化不能直接归给一个任务。临近上限停派，恢复前核刷新和剩余窗口。不能将被打断的任务直接算成失败后重发。

## 3. 进 worktree 之后:先 `npm ci`

`.claude/worktrees/*` 没有自己的 node_modules 时,Node 解析会向上爬到主 checkout 的
`~/code/gladlog/node_modules`,`@gladlog/*` 的 workspace 符号链接指向**主 checkout 当前
分支**的源码 —— typecheck 报「Module has no exported member」这类看起来像 main 坏了的错
(2026-07-29 实锤:主 checkout 停在 `feature/obs-recording`,worktree 引用不到 main 新加的
`englishNameIndex`)。

worktree 根目录的 `node_modules` 如果软链到另一棵 worktree,`@gladlog/*` 会解析到
那棵树的源码,测试和 typecheck 都会跑错代码。每棵 worktree 在运行测试、presubmit 或
typecheck 前,都在自己的根目录执行一次 `npm ci`。

修复流水线的车道不手敲 `npm ci`,用 `$EVAL/pipeline/tools/wt_setup.sh <T> --base <ref>`
建树(`$EVAL` 是车道启动器导出的评测仓根目录;车道外手动用时换成自己配置的
`$GLADLOG_EVAL_HOME`):它给这棵 worktree 建自己的
`node_modules` 垫片(第三方包链到主 checkout 的安装,`@gladlog/*` 和 `.bin` 复制成指向本树的
相对链接);主 checkout 的 `package-lock.json` 与本树不一致、或主 checkout 还没装
`node_modules` 时,退回在本树里 `npm install`。最后自检每个 `@gladlog/*` 都解析在本树里,
不过就退出 2;现成的树用 `$EVAL/pipeline/tools/wt_setup.sh --check <dir>` 复查。流水线以外的会话照上面在自己根目录 `npm ci`。
**vitest 能过不代表解析对** —— vite alias 直指 src,tsc 走 node_modules。

## 4. 运行被拒或连接中断

保留原命令、拒绝原因和执行状态，先确认是否已产生副作用。不要变形命令或换通道绕过审批。能独立做的只读检查或无信号模拟照做，真实断线与终止行为单列为未验证。若仍需授权，向用户说明哪一步被什么拦下及剩余风险。

## 5. 全库重任务共用调度

千场级 raw.txt 扫描吃内存,并行两三个 tsx 进程会 OOM。**2026-08-18 三次整机冻死的根因
就是并行 Claude 会话各自开语料扫描造成 node 风暴(74 进程 ~150GB),不是 app 泄漏** ——
先读 jetsam 再怀疑 app。验收扫描、探针、对照组走同一套调度。只在目标机明确支持、轻槽空闲并满足资源条件时并跑轻任务。见[开跑与恢复](../../../docs/commands/agent-workflows.md)。

中途 OOM/中断会丢基线文件 —— 基线数字、版本和输入清单写进持久交接记录。对话和提交说明里也要保留脱敏后的基线数字，避免会话重启后丢失。

## 低利用率与磁盘压力

先核执行机的运行和排队任务，再按可用内存、换页与磁盘决定能增加的独立工作。把同一清单分给多机时证明分片互斥、并集覆盖和两臂输入相同。模拟用例先按单件大小乘次数估算写盘，能用小样的用小样。写时复制的目录体积会重计共享块，实际余量以清理前后同一卷的读数为准。保留原档、唯一证据、在用目录和引用关系未核清的文件。

## 退场前核对

- 空闲可能是在等远端分片、裁决或取回。分别查工单、终端子进程、运行日志末行和交件回执。某次提交已进主线也不能说明工作树里后添的文件可以删。
- 先留下分支、完整提交和证据位置。核对未跟踪与忽略文件、跨树链接和占用者。确认已归还的会话先正常退出，再用 Git 移除已合入的干净工作树，保留分支。遇到独有内容、引用不清或移除被拒就跳过。归档会话、停止进程、回收磁盘分别记录。
