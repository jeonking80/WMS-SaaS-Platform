"use client";
import { useEffect, useRef, useState } from "react";
import { control, errorText, request } from "../api-client";
import { DestinationEditor, type DeliveryDestination } from "../components/destination-picker";
export default function Destinations({ role }: { role: string }) {
  const [search, setSearch] = useState(""),
    [page, setPage] = useState(1),
    [rows, setRows] = useState<DeliveryDestination[]>([]),
    [totalPages, setTotalPages] = useState(1),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0),
    [editor, setEditor] = useState<DeliveryDestination | "new" | null>(null),
    [notice, setNotice] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setRows([]);
    setError("");
    const timer = setTimeout(() => {
      request<{ destinations: DeliveryDestination[]; pagination: { total_pages: number } }>(
        `/api/delivery-destinations?q=${encodeURIComponent(search)}&page=${page}&page_size=20${role === "admin" ? "&include_inactive=true" : ""}`,
      )
        .then((data) => {
          if (generation.current === current) {
            setRows(data.destinations);
            setTotalPages(data.pagination.total_pages || 1);
            setLoading(false);
          }
        })
        .catch((e) => {
          if (generation.current === current) {
            setError(errorText(e));
            setLoading(false);
          }
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [search, page, role, refresh]);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-bold">배송지 관리</h1>
        {role === "admin" && (
          <button type="button" className={control} onClick={() => setEditor("new")}>
            새 배송지 등록
          </button>
        )}
      </div>
      <p className="my-4 text-slate-600">
        거래처별 배송지를 한 번 등록하고 출고 전표에서 선택하세요.
        {role !== "admin" && " 등록·수정은 관리자에게 요청하세요."}
      </p>
      {notice && (
        <p role="status" className="my-3 text-green-800">
          {notice}
        </p>
      )}
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <label className="block min-w-0 flex-1 basis-80 sm:max-w-xl">
          <span className="text-sm font-semibold text-slate-700">배송지 검색</span>
          <input
            type="search"
            className={`${control} mt-1 block w-full`}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="거래처, 배송지 이름 또는 주소"
          />
        </label>
        <button type="button" className={control} onClick={() => setRefresh((v) => v + 1)}>
          배송지 목록 새로고침
        </button>
      </div>
      {loading ? (
        <p role="status">배송지 불러오는 중…</p>
      ) : error ? (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <p>등록된 배송지가 없습니다.{role !== "admin" && " 관리자에게 배송지 등록을 요청하세요."}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {rows.map((row) => (
            <li key={row.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold [overflow-wrap:anywhere]">
                  {row.recipient_name} · {row.name}
                </h2>
                <span
                  className={`rounded-full px-2 py-1 text-xs ${row.active ? "bg-green-50 text-green-800" : "bg-slate-100 text-slate-600"}`}
                >
                  {row.active ? "사용 중" : "비활성"}
                </span>
              </div>
              <p className="my-3 whitespace-pre-wrap text-slate-600 [overflow-wrap:anywhere]">
                {row.postal_code && `(${row.postal_code}) `}
                {row.delivery_address}
              </p>
              {role === "admin" && (
                <button
                  type="button"
                  className={control}
                  onClick={() => setEditor(row)}
                  aria-label={`${row.recipient_name} ${row.name} 수정`}
                >
                  수정
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="my-6 flex items-center justify-center gap-4">
        <button className={control} disabled={loading || page <= 1} onClick={() => setPage((v) => v - 1)}>
          이전
        </button>
        <span>
          {page} / {totalPages} 페이지
        </span>
        <button className={control} disabled={loading || page >= totalPages} onClick={() => setPage((v) => v + 1)}>
          다음
        </button>
      </div>
      {editor && (
        <DestinationEditor
          destination={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            setNotice("배송지를 저장했습니다.");
            setRefresh((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
