// 通用导入管线执行器：按顺序执行步骤，步骤返回非 undefined 结果时提前结束。
// 步骤约定：返回 undefined 表示继续；返回 { status, ... } 表示终止并作为本次导入结果。

export async function runPipeline(steps, ctx) {
  for (const step of steps) {
    const result = await step(ctx)
    if (result !== undefined) return result
  }
  return { status: 'ok' }
}
