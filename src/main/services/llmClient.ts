export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface Connection {
  base_url: string;
  model: string;
  apiKey: string;
}

export function normalizeBaseUrl(input: string): string {
  const value = typeof input === "string" ? input.trim() : "";
  const invalid = "请输入有效的 HTTP 或 HTTPS Base URL，仅包含服务地址和路径";
  if (!/^https?:\/\/[^/\s]/i.test(value) || /[?#\\\s]/.test(value)) throw new Error(invalid);
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error(invalid); }
  if (!url.hostname || url.username || url.password) throw new Error(invalid);
  return url.href.replace(/\/+$/, "");
}

function httpError(status: number): Error {
  let hint = "请检查服务状态与请求配置";
  if (status === 401 || status === 403) hint = "认证失败，请检查 API Key 和模型访问权限";
  if (status === 404) hint = "未找到接口或模型，请检查 Base URL 和模型名称";
  if (status === 400 || status === 413) hint = "请检查模型名称或缩小请求范围";
  if (status === 429) hint = "请求过于频繁或额度不足，请检查额度后重试";
  if (status >= 500) hint = "模型服务暂时不可用，请稍后重试";
  return new Error(`模型服务返回 HTTP ${status}，${hint}`);
}

interface ChatCompletion {
  choices?: { finish_reason?: string | null; message?: { content?: unknown } }[];
}

function replyText(payload: ChatCompletion | null, ping: boolean): string {
  const choice = payload?.choices?.[0];
  if (choice?.finish_reason === "length" && !ping) throw new Error("模型回复已截断，请缩小分析范围或调整模型输出上限后重试");
  if (choice?.finish_reason === "content_filter") throw new Error("模型服务过滤了回复，请调整请求后重试");
  if (choice?.finish_reason === "tool_calls" || choice?.finish_reason === "function_call") {
    throw new Error("模型请求调用工具，请选择可直接返回文本的模型");
  }
  const content = choice?.message?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text).join("").trim();
}

export function createLlmClient(fetchImpl: typeof fetch = fetch) {
  return async function complete(connection: Connection, messages: ChatMessage[], purpose: "analysis" | "ping" = "analysis"): Promise<string> {
    const endpoint = normalizeBaseUrl(connection.base_url) + "/chat/completions";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (connection.apiKey) headers.Authorization = "Bearer " + connection.apiKey;
    const ping = purpose === "ping";
    const timeoutMs = ping ? 20_000 : 90_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Upstream error bodies, statusText and fetch exceptions may echo Authorization.
      let response: Response;
      try {
        response = await fetchImpl(endpoint, { method: "POST", headers, redirect: "error", signal: controller.signal,
          body: JSON.stringify({ model: connection.model, messages, max_tokens: ping ? 8 : undefined }),
        });
      } catch { throw new Error("无法连接模型服务，请检查网络和 Base URL"); }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw httpError(response.status);
      }
      let payload: ChatCompletion | null;
      try { payload = await response.json(); }
      catch { throw new Error("模型服务返回了无效的 JSON 响应"); }
      const reply = replyText(payload, ping);
      if (!reply) throw new Error("模型服务未返回有效的文本回复，请检查模型与接口格式");
      if (connection.apiKey && reply.includes(connection.apiKey)) {
        throw new Error("模型回复包含认证信息，已丢弃本次回复");
      }
      return reply;
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`模型请求超时（${timeoutMs / 1000} 秒），请稍后重试`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}
