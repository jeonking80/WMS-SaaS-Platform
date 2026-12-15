export const control =
  "min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm transition-colors hover:border-slate-400 focus:border-blue-500 disabled:cursor-wait disabled:opacity-50";
const messages: Record<string, string> = {
  STOCK_OVERFLOW: "재고 수량 한도를 초과합니다. 수량을 확인하세요.",
  IDEMPOTENCY_CONFLICT: "이 확정 요청이 기존 요청과 다릅니다. 최신 전표를 다시 불러오세요.",
  RETRYABLE_TRANSACTION: "일시적으로 처리하지 못했습니다. 같은 요청으로 다시 시도하세요.",
  CONFLICT: "이미 사용 중인 코드입니다.",
  REFERENCE_CONFLICT: "참조 중인 정보와 충돌합니다.",
  INACTIVE_REFERENCE: "비활성 정보는 선택할 수 없습니다.",
  IN_USE: "사용 중인 정보는 비활성화할 수 없습니다.",
  REFERENCE_NOT_FOUND: "활성 상태의 같은 회사 기준정보를 선택하세요.",
  INVALID_STATE: "초안 상태에서만 처리할 수 있습니다.",
  ORIGIN_FORBIDDEN: "요청 출처를 확인할 수 없습니다. 페이지를 새로고침하세요.",
  MEMBERSHIP_REQUIRED: "회사 접근 권한이 없습니다.",
  ROLE_FORBIDDEN: "접근 권한이 없습니다.",
  UNAUTHENTICATED: "로그인이 필요합니다. 다시 로그인하세요.",
  NOT_FOUND: "요청한 정보를 찾을 수 없습니다.",
  VALIDATION_ERROR: "입력값을 확인하세요.",
  INVALID_INPUT: "입력값을 확인하세요.",
  DUPLICATE_CODE: "이미 사용 중인 코드입니다.",
  VERSION_CONFLICT: "다른 사용자가 전표를 변경했습니다. 최신 정보를 다시 불러오세요.",
  SERVICE_UNAVAILABLE: "서버에 연결할 수 없습니다. 다시 시도하세요.",
};
export class RequestError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(messages[code] || "요청을 처리하지 못했습니다. 입력값과 접근 권한을 확인하세요.");
  }
}
export async function request<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok)
    throw new RequestError(res.status, typeof data.error === "string" ? data.error : data.error?.code || "UNKNOWN");
  return data;
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "서버에 연결할 수 없습니다.";
}
export type MasterRow = {
  id: string;
  code: string;
  name: string;
  active: boolean;
  min_stock?: number | string;
  warehouse_id?: string;
};
