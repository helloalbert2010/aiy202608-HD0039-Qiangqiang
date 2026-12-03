# 线上恢复步骤

## 确认恢复后的数据库

在 Supabase 控制台核对项目状态与 Project URL。运行仅返回数量的查询，确认 `records`、`notes`、`categories`、`archive_meta` 来自预期的项目或备份。首次历史数据迁移前保留备份，避免导入过时的浏览器缓存。

对恢复后的项目应用 [AI 请求配额迁移](../supabase/migrations/202612030001_archive_ai_quota.sql)。全新项目需要先应用项目同目录的两份基础迁移。

## 配置 Vercel

| 变量 | 值或来源 |
| --- | --- |
| `VITE_ARCHIVE_CLOUD_PROXY` | `true`，已在 vercel.json 设置 |
| `VITE_ARCHIVE_AI_PROXY` | `true`，已在 vercel.json 设置 |
| `SUPABASE_URL` | 恢复后可访问的 Project URL |
| `ARCHIVE_AI_SUPABASE_KEY` | 该项目的服务端 secret key |
| `ARCHIVE_AI_ACCESS_CODE` | 随机生成的共享访问码，至少 32 个字符 |
| `DEEPSEEK_API_KEY`、`GLM_API_KEY` | 在供应商控制台轮换后生成的 Key |

从 Vercel 环境移除旧的 `VITE_DEEPSEEK_API_KEY`、`VITE_GLM_API_KEY` 与生产环境的 `VITE_SUPABASE_*`。在各供应商控制台撤销旧模型 Key。旧 Vercel 部署和已分发的 Android 安装包可能仍保留原值，撤销后旧值会失效。

## 切换访问并验收

1. 在预览部署打开设置页，填写访问码。检查已有记录、随手记、分类和事件星球，再用专门创建的测试条目验证保存、更新和删除。
2. 验证 AI 对话、文字摘要、图片分析、语音转写和文档提取。检查退出后直接调用两条服务端接口会收到 HTTP 401。
3. 确认 Web 和需保留的移动客户端可以通过新接口访问归档，再应用 [归档数据访问限制](../supabase/manual/restrict_archive_tables.sql)，撤销旧匿名 Key 对归档表的读写权限。已安装的旧 Android 包直接访问旧项目，需要替换后才能读取归档。
4. 发布生产版本并在自定义域名复验。用户从设置页保存访问码后可以使用云端归档。上传的附件原件仍保存在当前浏览器或本机项目目录。
