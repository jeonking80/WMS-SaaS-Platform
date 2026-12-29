"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { errorText, request } from "./api-client";
import { seoulTime } from "./list-controls";
type Data = {
  as_of: string;
  metrics: Record<string, number | string>;
  daily: { date: string; inbound: number; outbound: number; reversals: number }[];
  low_stock: { id: string; code: string; name: string; min_stock: string; quantity: string }[];
  setup: { items: number; warehouses: number; locations: number; destinations: number };
  pending: {
    id: string;
    document_number: string;
    kind: string;
    recipient_name: string | null;
    warehouse_name: string;
    created_at: string;
  }[];
  recent: {
    id: string;
    document_number: string;
    kind: string;
    status: string;
    posted_at: string | null;
    reversed_at: string | null;
  }[];
};
const kinds: Record<string, string> = { INBOUND: "입고", OUTBOUND: "출고", TRANSFER: "이동" };
const statuses: Record<string, string> = { POSTED: "확정", REVERSED: "확정 취소", DRAFT: "초안" };
const metrics = [
  { key: "stocked_items", label: "재고 보유 품목", unit: "품목", href: "/dashboard/stock" },
  { key: "today_inbound", label: "오늘 입고", unit: "건", href: "/dashboard/history?kind=INBOUND" },
  { key: "today_outbound", label: "오늘 출고", unit: "건", href: "/dashboard/history?kind=OUTBOUND" },
  { key: "today_reversals", label: "오늘 확정 취소", unit: "건", href: "/dashboard/history?status=REVERSED" },
  {
    key: "pending_outbound",
    label: "미확정 출고",
    unit: "건",
    href: "/dashboard/documents?kind=OUTBOUND&status=DRAFT",
  },
  { key: "low_stock_items", label: "최소 재고 미달 품목", unit: "품목", href: "/dashboard/stock" },
];
const setupSteps = [
  {
    key: "items" as const,
    label: "품목 등록",
    description: "관리할 품목과 최소 재고를 설정하세요.",
    href: "/dashboard/master?tab=items",
  },
  {
    key: "warehouses" as const,
    label: "창고 등록",
    description: "재고를 보관할 창고를 등록하세요.",
    href: "/dashboard/master?tab=warehouses",
  },
  {
    key: "locations" as const,
    label: "로케이션 등록",
    description: "창고 안의 보관 위치를 지정하세요.",
    href: "/dashboard/master?tab=locations",
  },
  {
    key: "destinations" as const,
    label: "배송지 등록",
    description: "출고 시 사용할 배송지를 등록하세요.",
    href: "/dashboard/delivery-destinations",
  },
];
export default function HomeMetrics({ role = "viewer" }: { role?: string }) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const canWrite = role !== "viewer";
  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await request<Data>("/api/dashboard"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const max = Math.max(1, ...(data?.daily.flatMap((d) => [d.inbound, d.outbound, d.reversals]) ?? []));
  const seoulDay = data
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(data.as_of))
    : "";
  function metricHref(metric: (typeof metrics)[number]) {
    if (!metric.key.startsWith("today_")) return metric.href;
    const params = new URLSearchParams(metric.href.split("?")[1]);
    params.set("originals_only", "true");
    params.set("date_from", seoulDay);
    params.set("date_to", seoulDay);
    params.set("date_field", metric.key === "today_reversals" ? "reversed_at" : "posted_at");
    return `/dashboard/history?${params}`;
  }
  return (
    <div className="mt-7 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap gap-2">
          {canWrite ? (
            Object.entries(kinds).map(([key, label]) => (
              <Link
                prefetch={false}
                key={key}
                href={`/dashboard/documents?new=${key}`}
                className={key === "INBOUND" ? "primary-action" : "secondary-action"}
              >
                <span aria-hidden="true">＋</span>
                {label} 작성
              </Link>
            ))
          ) : (
            <Link prefetch={false} href="/dashboard/stock" className="primary-action">
              재고 조회하기
            </Link>
          )}
        </div>
        <button className="secondary-action" disabled={loading} onClick={() => void load()}>
          {loading ? "불러오는 중…" : "대시보드 새로고침"}
        </button>
      </div>
      {loading && (
        <p role="status" className="text-sm text-slate-500">
          최신 업무 현황을 불러오는 중…
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error} 새로고침하여 다시 시도하세요.
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-base font-bold">오늘의 운영 현황</h2>
            <p className="text-xs text-slate-500">조회 시각: {seoulTime(data.as_of)} · 서울 기준</p>
          </div>
          <dl className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">
            {metrics.map((m) => (
              <div className="metric-card" key={m.key}>
                <dt className="text-xs font-semibold text-slate-500">
                  {canWrite || m.key !== "pending_outbound" ? (
                    <Link prefetch={false} href={metricHref(m)}>
                      {m.label}
                      <span aria-hidden="true" className="float-right text-slate-400">
                        ↗
                      </span>
                    </Link>
                  ) : (
                    m.label
                  )}
                </dt>
                <dd className="metric-value">
                  {data.metrics[m.key]}
                  <span className="ml-1.5 text-xs font-medium text-slate-400">{m.unit}</span>
                </dd>
              </div>
            ))}
          </dl>
          {data.setup && setupSteps.some((s) => data.setup[s.key] === 0) && (
            <section className="panel border-blue-200">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="panel-title">운영을 시작하기 위한 준비</h2>
                  <p className="panel-description">
                    {role === "admin"
                      ? "기준정보를 등록하면 입출고 전표를 작성할 수 있습니다."
                      : "아래 기준정보가 아직 준비되지 않았습니다. 회사 관리자에게 등록을 요청하세요."}
                  </p>
                </div>
                <span className="status-badge">
                  {setupSteps.filter((s) => data.setup[s.key] > 0).length} / 4 준비 완료
                </span>
              </div>
              <ol className="mt-5 grid gap-3 sm:grid-cols-2">
                {setupSteps.map((s) => (
                  <li
                    key={s.key}
                    className={`rounded-lg border p-4 ${data.setup[s.key] > 0 ? "border-slate-100 bg-slate-50" : "border-blue-100 bg-blue-50/50"}`}
                  >
                    <div className="flex justify-between gap-2">
                      <span className="text-sm font-bold">{s.label}</span>
                      <span className="text-xs text-slate-500">
                        {data.setup[s.key] > 0 ? `${data.setup[s.key]}개 등록됨` : "등록 필요"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">{s.description}</p>
                    {canWrite && data.setup[s.key] === 0 && (
                      <Link prefetch={false} href={s.href} className="text-link mt-3 inline-block text-xs">
                        {role === "admin" ? "등록하러 가기" : "기준정보 확인"} →
                      </Link>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}
          {canWrite && (
            <section className="panel">
              <div className="mb-5 flex items-center justify-between gap-3">
                <div>
                  <h2 className="panel-title">처리할 전표</h2>
                  <p className="panel-description">최근 작성된 초안을 확인하고 업무를 이어가세요.</p>
                </div>
                <Link prefetch={false} className="text-link text-xs" href="/dashboard/documents?status=DRAFT">
                  초안 전체 보기 →
                </Link>
              </div>
              {data.pending?.length ? (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>전표 번호</th>
                        <th>구분</th>
                        <th>창고 / 수령인</th>
                        <th>작성 시각</th>
                        <th>상태</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.pending.map((d) => (
                        <tr key={d.id}>
                          <td>
                            <Link
                              prefetch={false}
                              className="text-link whitespace-nowrap"
                              href={`/dashboard/documents?id=${d.id}`}
                            >
                              {d.document_number}
                            </Link>
                          </td>
                          <td>{kinds[d.kind] ?? d.kind}</td>
                          <td>
                            {d.warehouse_name}
                            {d.recipient_name && (
                              <span className="block text-xs text-slate-500">{d.recipient_name}</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap text-slate-500">{seoulTime(d.created_at)}</td>
                          <td>
                            <span className="status-badge">초안</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-state">
                  처리할 초안 전표가 없습니다.
                  <br />
                  <Link
                    prefetch={false}
                    className="text-link mt-2 inline-block"
                    href="/dashboard/documents?new=INBOUND"
                  >
                    새 입고 전표 작성 →
                  </Link>
                </div>
              )}
            </section>
          )}
          <div className="dashboard-grid">
            <section className="panel">
              <h2 className="panel-title">최근 7일 확정 현황</h2>
              <p className="panel-description">날짜별 입고·출고·확정 취소 건수 · 서울 기준</p>
              <div className="my-5 flex gap-4 text-xs text-slate-500">
                {[
                  ["bg-blue-600", "입고"],
                  ["bg-cyan-400", "출고"],
                  ["bg-slate-300", "확정 취소"],
                ].map(([color, label]) => (
                  <span key={label} className="flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-sm ${color}`} />
                    {label}
                  </span>
                ))}
              </div>
              <div
                role="img"
                aria-label={`최근 7일 추이. ${data.daily.map((d) => `${d.date}: 입고 ${d.inbound}건, 출고 ${d.outbound}건, 확정 취소 ${d.reversals}건`).join(". ")}`}
              >
                <div className="chart-bars" aria-hidden="true">
                  {data.daily.map((d) => (
                    <div className="chart-day" key={d.date}>
                      {(["inbound", "outbound", "reversals"] as const).map((key, i) => (
                        <div
                          key={key}
                          className={`chart-bar ${["bg-blue-600", "bg-cyan-400", "bg-slate-300"][i]}`}
                          style={{ height: d[key] ? `${Math.max(3, (d[key] / max) * 100)}%` : "2px" }}
                        />
                      ))}
                    </div>
                  ))}
                </div>
                <div aria-hidden="true" className="mt-2 flex text-center text-[10px] text-slate-400">
                  {data.daily.map((d) => (
                    <span className="flex-1" key={d.date}>
                      {d.date.slice(5)}
                    </span>
                  ))}
                </div>
              </div>
              <details className="mt-5 text-xs text-slate-600">
                <summary className="cursor-pointer font-semibold">일별 수치 보기</summary>
                <div className="mt-3 overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>날짜 (서울)</th>
                        <th>입고</th>
                        <th>출고</th>
                        <th>확정 취소</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.daily.map((d) => (
                        <tr key={d.date}>
                          <td>{d.date}</td>
                          <td>{d.inbound}</td>
                          <td>{d.outbound}</td>
                          <td>{d.reversals}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
            <section className="panel">
              <div className="mb-5 flex items-center justify-between gap-3">
                <div>
                  <h2 className="panel-title">최소 재고 미달</h2>
                  <p className="panel-description">보충이 필요한 품목을 확인하세요.</p>
                </div>
                <Link prefetch={false} href="/dashboard/stock" className="text-link text-xs">
                  재고 보기 →
                </Link>
              </div>
              {data.low_stock.length === 0 ? (
                <p className="empty-state">최소 재고 미달 품목이 없습니다.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>품목</th>
                        <th>현재 수량</th>
                        <th>최소 재고</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.low_stock.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <Link prefetch={false} href={`/dashboard/stock?item_id=${r.id}`} className="text-link">
                              {r.name}
                              <span className="block text-xs font-normal text-slate-400">{r.code}</span>
                            </Link>
                          </td>
                          <td className="font-bold text-amber-700">{r.quantity}</td>
                          <td className="text-slate-500">{r.min_stock}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
          <section className="panel">
            <div className="mb-5 flex items-center justify-between gap-3">
              <div>
                <h2 className="panel-title">최근 확정 전표</h2>
                <p className="panel-description">확정 및 확정 취소된 재고 변동을 확인하세요.</p>
              </div>
              <Link prefetch={false} href="/dashboard/history" className="text-link text-xs">
                확정 이력 전체 보기 →
              </Link>
            </div>
            {data.recent.length === 0 ? (
              <p className="empty-state">확정된 전표가 없습니다. 전표를 확정하면 여기에 표시됩니다.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>전표 번호</th>
                      <th>구분</th>
                      <th>상태</th>
                      <th>처리 시각 (서울)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <Link
                            prefetch={false}
                            className="text-link whitespace-nowrap"
                            href={`/dashboard/history?id=${d.id}`}
                          >
                            {d.document_number}
                          </Link>
                        </td>
                        <td>{kinds[d.kind] ?? d.kind}</td>
                        <td>
                          <span
                            className={`status-badge ${d.status === "REVERSED" ? "!bg-amber-50 !text-amber-700" : ""}`}
                          >
                            {statuses[d.status] ?? d.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap text-slate-500">
                          {seoulTime(d.reversed_at ?? d.posted_at ?? data.as_of)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
