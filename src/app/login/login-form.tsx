"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { safeNextPath } from "./redirect";

export default function LoginForm({
  nextPath = "/dashboard",
  demoEnabled = false,
}: {
  nextPath?: string;
  demoEnabled?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function finishSignIn(target: string) {
    const identity = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    if (!identity.ok) {
      setError("회사 접근 권한을 확인할 수 없습니다. 관리자에게 문의하세요.");
      return;
    }
    router.replace(target);
    router.refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.get("email"), password: data.get("password") }),
      });
      if (!response.ok) {
        setError("로그인할 수 없습니다. 이메일과 비밀번호를 확인한 후 다시 시도하세요.");
        return;
      }
      await finishSignIn(safeNextPath(nextPath, "/dashboard"));
    } catch {
      setError("서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.");
    } finally {
      setPending(false);
    }
  }

  async function signInDemo() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/demo-login", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) {
        setError("체험 계정 로그인에 실패했습니다. 잠시 후 다시 시도하세요.");
        return;
      }
      const demoTarget = nextPath === "/dashboard" ? "/dashboard/v2" : safeNextPath(nextPath, "/dashboard/v2");
      await finishSignIn(demoTarget);
    } catch {
      setError("서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="mt-8 space-y-5 rounded-2xl border border-slate-200 bg-white p-6"
      aria-busy={pending}
    >
      <div>
        <label htmlFor="email" className="block text-sm font-semibold">
          이메일
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          disabled={pending}
          className="mt-2 w-full rounded-lg border border-slate-300 p-3 focus:outline-2 focus:outline-blue-700"
        />
      </div>
      <div>
        <label htmlFor="password" className="block text-sm font-semibold">
          비밀번호
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          disabled={pending}
          className="mt-2 w-full rounded-lg border border-slate-300 p-3 focus:outline-2 focus:outline-blue-700"
        />
      </div>
      {error && (
        <p role="alert" className="text-sm leading-6 text-red-700">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-blue-800 px-4 py-3 font-semibold text-white hover:bg-blue-900 disabled:opacity-60"
      >
        {pending ? "로그인 중…" : "로그인"}
      </button>
      {demoEnabled && (
        <div className="border-t border-slate-200 pt-4">
          <button
            type="button"
            disabled={pending}
            onClick={() => void signInDemo()}
            className="w-full rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-900 hover:bg-blue-100 disabled:opacity-60"
          >
            체험 계정으로 바로 둘러보기
          </button>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            사전 구성된 데모 창고의 운영 관제 화면으로 즉시 이동합니다.
          </p>
        </div>
      )}
    </form>
  );
}
