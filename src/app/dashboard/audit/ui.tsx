"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { control, errorText, request } from "../api-client";
import { Pager, seoulTime, type Pagination } from "../list-controls";
const actionNames: Record<string, string> = {
  POST_DOCUMENT: "전표 확정",
  POST_INBOUND: "입고 확정",
  POST_OUTBOUND: "출고 확정",
  POST_TRANSFER: "이동 확정",
  REVERSE_DOCUMENT: "전표 확정 취소",
  CREATE_DOCUMENT: "전표 작성",
  UPDATE_DOCUMENT: "전표 수정",
  CANCEL_DOCUMENT: "전표 취소",
};
type Entry = {
  id: string;
  document_id?: string;
  docid?: string;
  document_number?: string;
  actor_name: string;
  action: string;
  created_at: string;
};
export default function Audit() {
  const [entries, setEntries] = useState<Entry[]>([]),
    [pagination, setPagination] = useState<Pagination | null>(null),
    [page, setPage] = useState(1),
    [q, setQ] = useState(""),
    [applied, setApplied] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setEntries([]);
    setPagination(null);
    setError("");
    setLoading(true);
    request<{ entries: Entry[]; pagination: Pagination }>(
      `/api/audit-logs?page=${page}&page_size=25&q=${encodeURIComponent(applied)}`,
    )
      .then((d) => {
        if (active) {
          setEntries(d.entries);
          setPagination(d.pagination);
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, applied]);
  return (
    <>
      <h1 className="text-3xl font-bold">감사 로그</h1>
      <form
        className="my-5 flex flex-wrap gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setApplied(q);
        }}
      >
        <label className="flex items-center">
          <span>감사 로그 검색</span>
          <input className={`${control} ml-3`} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button className={control}>검색 적용</button>
        <button
          type="button"
          className={control}
          onClick={() => {
            setQ("");
            setApplied("");
            setPage(1);
          }}
        >
          검색 초기화
        </button>
      </form>
      {loading && <p role="status">불러오는 중…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && entries.length === 0 && <p className="mb-3 text-slate-600">감사 로그가 없습니다.</p>}
      <section className="overflow-x-auto rounded-xl border bg-white p-5">
        <table className="w-full min-w-[640px] text-left text-sm [&_th]:pb-3 [&_th]:pr-4 [&_td]:pr-4">
          <thead>
            <tr>
              <th>처리 시각 (서울)</th>
              <th>작업자</th>
              <th>작업</th>
              <th>전표 번호</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className="border-t">
                <td className="whitespace-nowrap py-3">{seoulTime(e.created_at)}</td>
                <td>{e.actor_name || "작업자 정보 없음"}</td>
                <td>{actionNames[e.action] || "기타 작업"}</td>
                <td>
                  {e.document_id || e.docid ? (
                    <Link
                      prefetch={false}
                      className="text-blue-800 underline"
                      href={`/dashboard/history?id=${e.document_id ?? e.docid}`}
                    >
                      {e.document_number || "전표 상세 보기"}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <Pager value={pagination} onChange={setPage} pending={loading} />
    </>
  );
}
