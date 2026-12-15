import Link from "next/link";

const capabilities = [
  {
    number: "01",
    title: "운영 관제와 품절 예측",
    description:
      "납기 초과·입고 지연·승인 대기·예약 차단 위치를 심각도 순으로 모아 바로 처리 화면으로 이동하고, 최근 28일 출하 원장 기반으로 품절 예상일을 제시합니다.",
  },
  {
    number: "02",
    title: "현장 입출고와 불변 원장",
    description:
      "수령·검수·적치부터 예약·피킹·포장·출하까지 7개 재고 지표(H·S·A·R·P·Q·B)로 구분하고, SHA-256 멱등 키와 트랜잭션 원장 대사로 중복·불일치를 차단합니다.",
  },
  {
    number: "03",
    title: "읽기 전용 AI 도우미와 보안 통제",
    description:
      "PostgreSQL RLS로 회사 데이터를 DB 수준에서 격리하고, 과납·실사 조정은 독립 승인권자만 확정합니다. AI 도우미는 권한 범위 안에서만 읽기 전용으로 조회합니다.",
  },
];

const flowSteps = [
  ["01", "운영 관제 · AI 조회", "KPI · 납기 위험 · 품절 예측 · 창고 배치도 · 자연어 조회"],
  ["02", "입고 · 출고 · 예외 처리", "수령·검수·적치 · 예약·피킹·포장·출하 · 과납 보류·독립 승인"],
  ["03", "불변 원장 · 다중 테넌트", "PostgreSQL RLS · 멱등성 키 · 원장 대사 · 관리자 감사 로그"],
] as const;

export default function Home() {
  return (
    <main className="min-h-screen bg-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <Link href="/" className="flex items-center gap-3 text-xl font-extrabold">
          <span className="brand-mark" aria-hidden="true">
            W
          </span>
          WMS Lite
        </Link>
        <div className="flex items-center gap-3">
          <a
            href="/portfolio/wms-lite-portfolio.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-slate-600 hover:text-slate-900"
          >
            포트폴리오 PDF
          </a>
          <Link href="/login?next=%2Fdashboard%2Fv2" className="secondary-action">
            로그인 →
          </Link>
        </div>
      </header>

      <section className="border-y border-slate-100 bg-slate-50">
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-16 md:grid-cols-[1.1fr_1fr] md:py-24">
          <div>
            <p className="eyebrow !text-blue-600">MULTI-TENANT WAREHOUSE CONTROL TOWER</p>
            <h1 className="mt-5 text-4xl font-extrabold leading-tight tracking-tight text-slate-900 sm:text-5xl">
              매일의 창고 업무,
              <br />
              <span className="text-blue-600">명확한 재고의 흐름.</span>
            </h1>
            <p className="mt-6 max-w-lg text-base leading-8 text-slate-600">
              여러 고객사가 한 서비스에서 각자의 창고를 안전하게 운영하는 멀티테넌트 WMS입니다. 운영 관제, 현장 입출고,
              불변 재고 원장, 읽기 전용 AI 도우미를 한곳에 모았습니다.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/login?next=%2Fdashboard%2Fv2" className="primary-action !px-6 !py-3">
                운영 관제 로그인 →
              </Link>
              <a
                href="/portfolio/wms-lite-portfolio.pdf"
                target="_blank"
                rel="noopener noreferrer"
                className="secondary-action !px-5 !py-3"
              >
                아키텍처·화면 요약 (PDF)
              </a>
            </div>
            <p className="mt-4 text-xs text-slate-500">
              관리자 · 운영 책임자 · 작업자 · 조회자 역할과 창고별 접근 권한 통제
            </p>
          </div>

          <div className="rounded-2xl bg-[#111f35] p-8 text-white shadow-xl">
            <p className="text-xs font-semibold tracking-widest text-blue-300">CONNECTED OPERATIONS</p>
            <h2 className="mt-3 text-2xl font-bold">관제에서 현장 작업, 원장 대사까지</h2>
            <div className="mt-8 space-y-4">
              {flowSteps.map(([n, title, detail]) => (
                <div key={n} className="flex gap-4 rounded-xl border border-slate-600/50 bg-slate-700/40 p-5">
                  <span className="font-mono text-sm text-blue-300">{n}</span>
                  <div>
                    <h3 className="text-sm font-bold">{title}</h3>
                    <p className="mt-1 text-xs text-slate-300">{detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section aria-label="주요 기능" className="mx-auto grid max-w-6xl gap-8 px-6 py-14 md:grid-cols-3">
        {capabilities.map((c) => (
          <article key={c.number}>
            <p className="text-xs font-bold text-blue-600">{c.number}</p>
            <h2 className="mt-3 text-lg font-bold">{c.title}</h2>
            <p className="mt-3 text-sm leading-7 text-slate-500">{c.description}</p>
          </article>
        ))}
      </section>

      <section aria-label="개발 진행 상태" className="mx-auto max-w-6xl border-t border-slate-200 px-6 py-8">
        <h2 className="text-sm font-semibold">현재 제공 기능</h2>
        <p data-testid="development-status" className="mt-2 text-sm leading-7 text-slate-500">
          운영 관제·AI 도우미·품절 예측·현장 입출고·반품·실사·독립 승인·외부 연계와 함께 회사 계정 로그인,
          기준정보·배송지 관리, 입출고·이동 전표, 재고 조회와 확정 이력을 제공합니다. 역할과 창고 권한에 따라 접근
          가능한 메뉴와 작업이 달라집니다.
        </p>
      </section>

      <footer className="mx-auto flex max-w-6xl justify-between px-6 py-6 text-xs text-slate-400">
        <span>WMS Lite</span>
        <span>멀티테넌트 창고 운영 관제 SaaS</span>
      </footer>
    </main>
  );
}
