"use client";
import Link from "next/link";
import { useState } from "react";
import { api, Field, message, Note, Submit } from "../dashboard/v2/common";
export default function AcceptInvitation({ token }: { token: string }) {
  const [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState("");
  async function submit() {
    if (password !== confirmation) {
      setError("두 비밀번호가 일치하지 않습니다.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/api/v2/identity/accept", "POST", { token, password });
      setPassword("");
      setConfirmation("");
      setDone(true);
      window.history.replaceState(null, "", "/invitation");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="v2" style={{ maxWidth: 520, padding: "60px 20px" }}>
      <section className="v2-card">
        <h1>WMS 계정 시작</h1>
        {done ? (
          <>
            <p className="v2-success" role="status">
              비밀번호를 설정했습니다. 발급받은 이메일과 새 비밀번호로 로그인하세요.
            </p>
            <Link href="/login">로그인으로 이동</Link>
          </>
        ) : !token ? (
          <>
            <p className="v2-alert">초대 정보가 없습니다. 회사 관리자에게 유효한 초대 링크를 요청하세요.</p>
            <Link href="/login">로그인</Link>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Note>
              초대받은 계정의 최초 비밀번호 또는 재설정 비밀번호를 설정합니다. 일회 링크는 유효기간 안에 한 번 사용할 수
              있습니다.
            </Note>
            <Field label="새 비밀번호 (12~128자)">
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
            <Field label="새 비밀번호 확인">
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                required
              />
            </Field>
            {error && (
              <p role="alert" className="v2-alert">
                {error.includes("처리할 수 없습니다")
                  ? "만료·취소·사용된 링크일 수 있습니다. 관리자에게 재발급을 요청하세요."
                  : error}
              </p>
            )}
            <Submit disabled={busy}>{busy ? "설정 중…" : "비밀번호 설정"}</Submit>
          </form>
        )}
      </section>
    </main>
  );
}
