# 无人白板评测暴露了哪些底层契约缺口

**CharDesk 已有共享的 Cell 提交底座。无人协作的主要缺口在调用准入、证据边界、任务写入范围，以及重开前后的状态表示。** [本地并发契约](../../packages/local-runtime/TRANSACTIONS.md) · [原题复跑评分](agent-whiteboard-repeats-001-review.yaml) · [配对对照评分](agent-whiteboard-parallel-controls-review.yaml)

## 分类归因

| 类别 | 已经证实 | 仍需验证 |
| --- | --- | --- |
| 本地运行时准入（F007） | 无 TUI 命中时，CLI 先打开临时可编辑会话、抢整张 Canvas 的写租约，再分发只读搜索。后台 TUI 已拥有文件，客户端走 IPC。受控搜索复现和 CLI 源码都确认了这个分流。 | 并行只读可走已保存快照，或路由到现有运行时读取未保存状态。两个入口该承诺何种可见性需要明确。 |
| 读取证据边界（F008） | 同一份普通 Cell 内容在 60 列窗里返回 `REF=D4`，78 列返回 `REF=D4P9`。当前一般横向裁切无明确边界信号，Markdown 区块可以额外报告 `clipped`。 | 给普通 Cell 读结果加边界信号后，模型能否可靠补读。并行搜索报锁是独立原因，会堵住一种补救路径。 |
| 写入范围和验证（F004、F006） | 多次运行的写入坐标在请求进入 CLI 时就已出错。提交层执行指定坐标，已有文档版本校验、影响范围、持久化回执。回执没有任务授权范围或预期结果可比对。 | 将读到的目标区域和版本绑定为写入前置条件，再用实际变更范围和预期内容做机器复核。试验用 Pi 适配器使用共享操作输入 schema，未把本地传输层的 `baseVersion` 和 `requestId` 暴露给模型。 |
| 本地持久化表示（F001、F005） | F001 的补位继承粗体已修复。F005 的主题前景显式化和默认行尾空格裁剪有两条独立链路。用例重开后 Canvas 版本相同，`storedStyle` 投影发生变化。 | 明确版本对应的规范化 Cell 状态，特别是隐式主题前景和默认空白是否有持久语义。实测主题前景变化没有改变该复现中的显示颜色。 |
| 事实和协作规则（F009、F010） | 模型写入了错误字段和相互矛盾的失败次数。下游可以得到正确的最终决策，同时沿用错误的依据。 | 在有固定格式的协作任务里验证字段与出处，遇到冲突显式保留分歧。需要对照验证提示、结构约束和模型各自的贡献。 |
| 调用选择和耗时（F002、F003） | 有一次先擦再写和一次 167 秒长尾。后者 13 次 CLI 调用累计约 2.78 秒。 | 分开记录模型、工具往返和编排时间，并比较工具引导；现有样本无法定位具体耗时来源。 |

对应证据见 [准入](../findings/F007-headless-parallel-search-lock.yaml)、[读边界](../findings/F008-whiteboard-clipped-citation.yaml)、[越界写](../findings/F004-handoff-write-scope.yaml)、[错误确认](../findings/F006-handoff-false-confirmation.yaml)、[保存表示](../findings/F005-stored-style-reopen-drift.yaml)、[错误字段](../findings/F009-whiteboard-evidence-field-mismatch.yaml)、[错误事实](../findings/F010-whiteboard-handoff-fact-mismatch.yaml)、[额外擦除](../findings/F002-redundant-erase.yaml)和[耗时](../findings/F003-end-to-end-latency.yaml)。

## 处理顺序

1. **拆离线只读准入与编辑所有权。** 先保留单写提交和现有恢复链路，让离线读取使用一致的已保存快照，活跃运行时继续提供当前状态。分别验收并行只读、文件完整性和版本冲突。[48 轮并发探针](../runs/unattended-whiteboard-concurrency-001/run.yaml) · [准入代码](../../packages/local-runtime/src/command.ts)
2. **让读出的证据能安全接到写入。** 先给普通 Cell 读取返回可机器判断的边界和继续读取信息，随后复用已有的快照版本、提交和影响报告，试点按区域限制的写入与结果校验。验收时分别检查越界被拦截、版本过期显式冲突、回执与目标区内容一致。[读取窗口](../../packages/canvas-capabilities/src/readWindow.ts) · [提交入口](../../packages/editor-core/src/CanvasDocumentRegistry.ts)
3. **明确重开等价性，单独评测任务约束。** 对持久化声明哪些 Cell 状态重开后必须等价。对事实和决策交接，分别检查来源、矛盾和最终结论，避免正确结论掩盖错误依据。[文档编解码](../../packages/editor-core/src/documentText.ts) · [事实传递问题](../findings/F010-whiteboard-handoff-fact-mismatch.yaml)

新一批模型并行试验里，贡献者进程重叠，写请求没有重叠。真实写请求竞态以确定性探针为准。该探针还确认文档级 `baseVersion` 会拒绝来自同一旧版本的第二笔写入，即使区域互不重叠。这是现有保守的冲突规则，区域级合并仍需产品契约与用例。
