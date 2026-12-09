// SPDX-License-Identifier: Apache-2.0
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Icon, Spinner, Stat, StatusDot, riskTone } from "./ui";
import { Markdown } from "./Markdown";
import type { AgentEventDto, SnapshotDto } from "./types";

/**
 * FINAL ANSWER SURFACE — deliberately separated from the execution trace.
 *
 * The trace answers "what did the agent DO?"; this panel answers
 * "what did the agent CONCLUDE?" — with the final answer, its evidence,
 * its confidence and the export/copy actions.
 */

export interface FinalAnswerProps {
  anchorRef?: React.Ref<HTMLElement | null>;
  answer: string;
  streamed: string;
  snapshot: SnapshotDto | null;
  events: AgentEventDto[];
  running: boolean;
  onCopy: (text: string) => void;
  onNotify: (tone: "flare" | "amber" | "rose", text: string) => void;
}

function extractEvidence(events: AgentEventDto[]): Array<{ tool: string; text: string; ok: boolean }> {
  return events
    .filter((e) => e.type === "tool.result")
    .map((e) => {
      const p = (e.payload ?? {}) as { tool?: string; ok?: boolean };
      return { tool: p.tool ?? "tool", text: e.detail ?? e.title, ok: p.ok !== false };
    });
}

function extractFlags(events: AgentEventDto[]): Array<{ code: string; severity: string; message: string }> {
  return events
    .filter((e) => e.type === "security.flag" || e.type === "tool.blocked")
    .map((e) => {
      const p = (e.payload ?? {}) as { code?: string; rule?: string; flags?: Array<{ code: string; severity: string; message: string }> };
      return {
        code: p.code ?? p.rule ?? e.type,
        severity: e.level === "error" ? "high" : e.level === "warn" ? "medium" : "low",
        message: e.title,
      };
    });
}

export function FinalAnswer({ anchorRef, answer, streamed, snapshot, events, running, onCopy, onNotify }: FinalAnswerProps) {
  const [tab, setTab] = useState<"answer" | "evidence" | "assurance">("answer");
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState(true);

  const text = (answer || streamed || "").trim();
  const isLive = !answer && Boolean(streamed);
  const evidence = useMemo(() => extractEvidence(events), [events]);
  const flags = useMemo(() => extractFlags(events), [events]);
  const verification = events.filter((e) => e.type === "verify.result").pop();
  const metrics = events.filter((e) => e.type === "metrics").pop();
  const metricsPayload = (metrics?.payload ?? {}) as Record<string, unknown>;

  // Auto-scroll the live answer unless the user scrolled up.
  useEffect(() => {
    if (!pinned || !isLive || !bodyRef.current) return;
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [streamed, isLive, pinned]);

  const download = () => {
    if (!text) return;
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus-answer-${snapshot?.id?.slice(0, 8) ?? "run"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("flare", "نُزّلت الإجابة كملف Markdown");
  };

  const confidence = snapshot?.confidence ?? 0;
  const tone = confidence >= 0.7 ? "flare" : confidence >= 0.45 ? "amber" : "rose";

  return (
    <section ref={anchorRef} className="panel tick-corners flex min-h-0 flex-col border-[#4fd1c5]/35 shadow-[0_0_0_1px_rgba(79,209,197,0.08),0_18px_40px_-24px_rgba(79,209,197,0.35)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-[#1e2836] bg-gradient-to-l from-[#0f1a20] via-[#0d1a1e] to-transparent px-3 py-2">
        <span className="grid h-7 w-7 place-items-center rounded border border-[#4fd1c5]/40 bg-[#4fd1c5]/10 text-[#7ff0e4]">
          <Icon name="spark" className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-[13px] font-bold tracking-tight text-white">الإجابة النهائية</h2>
          <p className="mono text-[10px] text-[#6f8098]">
            {snapshot ? `${snapshot.id.slice(0, 8)} · ${snapshot.mode}` : "في انتظار التشغيل"}
            {isLive ? " · يُكتب الآن" : snapshot?.status === "completed" ? " · مكتملة" : ""}
          </p>
        </div>

        <div className="ms-auto flex items-center gap-1.5">
          {snapshot && (
            <>
              <Badge tone={tone}>
                <StatusDot tone={tone} pulse={running} />
                ثقة {confidence.toFixed(2)}
              </Badge>
              <Badge tone={riskTone(snapshot.riskLevel)}>خطورة {snapshot.riskLevel}</Badge>
              <Badge tone="mist">{snapshot.tokensUsed.toLocaleString("en-US")} رمز</Badge>
              <Badge tone="violet">${Number(snapshot.costUsd ?? 0).toFixed(5)}</Badge>
              <Badge tone="mist">{snapshot.latencyMs}ms</Badge>
            </>
          )}
          <Button size="xs" tone="flare" onClick={() => { onCopy(text); onNotify("flare", "نُسخت الإجابة إلى الحافظة"); }} disabled={!text}>
            <Icon name="plus" /> نسخ
          </Button>
          <Button size="xs" tone="violet" onClick={download} disabled={!text}>
            <Icon name="download" /> تنزيل
          </Button>
        </div>
      </header>

      <nav className="flex items-center gap-1 border-b border-[#151d28] px-2 py-1.5">
        {(
          [
            ["answer", "الإجابة", "spark"],
            ["evidence", `الأدلة (${evidence.length})`, "search"],
            ["assurance", "الضمانات والتدقيق", "shield"],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition ${
              tab === id ? "border-[#4fd1c5]/50 bg-[#4fd1c5]/12 text-[#9ff0e6]" : "border-[#222d3b] bg-[#0f151d] text-[#8296ab] hover:text-white"
            }`}
          >
            <Icon name={icon} className="h-3 w-3" />
            {label}
          </button>
        ))}
        {isLive && (
          <span className="mono ms-auto flex items-center gap-1.5 text-[10.5px] text-[#4fd1c5]">
            <Spinner className="h-3 w-3" /> جارٍ الكتابة…
            <button onClick={() => setPinned((p) => !p)} className="rounded border border-[#222d3b] px-1 text-[9.5px] text-[#8296ab]">
              {pinned ? "إيقاف التمرير" : "تمرير تلقائي"}
            </button>
          </span>
        )}
      </nav>

      {/* ── ANSWER ─────────────────────────────────────────────────── */}
      {tab === "answer" && (
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {text ? (
            <>
              <Markdown text={text} className="max-w-none" />
              {isLive && <span className="mono mt-1 inline-block animate-pulse text-[12px] text-[#4fd1c5]">▍</span>}
            </>
          ) : (
            <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-center">
              <span className="text-[#33445a]">
                <Icon name="spark" className="h-8 w-8" />
              </span>
              <p className="text-[12.5px] text-[#8296ab]">لا توجد إجابة بعد</p>
              <p className="max-w-sm text-[11px] leading-relaxed text-[#5f7086]">
                الإجابة تُكتب هنا منفصلة تماماً عن مسار التنفيذ. عند بدء البث ستظهر كلمة بكلمة، ومعها الأدلة والضمانات في تبويبي «الأدلة» و«الضمانات».
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── EVIDENCE ───────────────────────────────────────────────── */}
      {tab === "evidence" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {evidence.length === 0 ? (
            <p className="text-[11.5px] text-[#5f7086]">لم تُستدعَ أي أداة — الإجابة مبنية على معرفة النموذج فقط (وتُعلَّم这一点 في الضمانات).</p>
          ) : (
            <ol className="space-y-2">
              {evidence.map((e, i) => (
                <li key={`${e.tool}-${i}`} className="rounded border border-[#1a2230] bg-[#0c1119] p-2">
                  <div className="flex items-center gap-1.5">
                    <Badge tone={e.ok ? "flare" : "rose"}>{e.ok ? "ناجحة" : "فاشلة"}</Badge>
                    <span className="mono text-[11px] text-[#dce7f2]">{e.tool}</span>
                    <span className="mono ms-auto text-[9.5px] text-[#4e5d70]">#{i + 1}</span>
                  </div>
                  <p className="mono mt-1 whitespace-pre-wrap break-words text-[10.5px] leading-relaxed text-[#8fa3b8]">{e.text.slice(0, 900)}</p>
                </li>
              ))}
            </ol>
          )}
          {verification && (
            <div className="mt-3 rounded border border-[#1e2836] bg-[#0f151d]/70 p-2">
              <SectionLabelTiny>نتيجة التحقق</SectionLabelTiny>
              <p className="mt-1 text-[11.5px] leading-relaxed text-[#cdd8e5]">{verification.title}</p>
              {verification.detail && <p className="mt-1 text-[11px] leading-relaxed text-[#8fa3b8]">{verification.detail}</p>}
            </div>
          )}
        </div>
      )}

      {/* ── ASSURANCE ─────────────────────────────────────────────── */}
      {tab === "assurance" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="الثقة المعلنة" value={confidence.toFixed(2)} tone={tone} hint="مقابل التحقق الفعلي" />
            <Stat label="نماذج حيّة" value={metricsPayload.llmCalls !== undefined ? String(metricsPayload.llmCalls) : "—"} hint="نداءات نموذج" />
            <Stat label="خطوات" value={metricsPayload.steps !== undefined ? String(metricsPayload.steps) : "—"} hint="دورات تفكير-فعل" />
            <Stat label="أدوات" value={metricsPayload.tools !== undefined ? String(metricsPayload.tools) : "—"} hint="استدعاءات" />
          </div>

          <div className="mt-3">
            <SectionLabelTiny>الضمانات المطبَّقة على هذا التشغيل</SectionLabelTiny>
            <ul className="mt-1.5 space-y-1">
              {[
                ["فحص الحقن المباشر وغير المباشر", "Prompt Security Guard + كاشف النموذج"],
                ["تجاوز التشفير", "كشف base64 ومحارف صفرية + homeoglyphs"],
                ["الامتياز الأدنى لكل استدعاء", "Progent (قواعد لكل أداة)"],
                ["عزل البيانات غير الموثوقة", "CaMeL — QUARANTINE + provenance"],
                ["قاعدة Rule of Two", "لا سياق يجمع الثلاثة معاً"],
                ["موافقة بشرية للأدوات عالية الخطورة", "HITL بمقاطعة واستئناف محفوظ"],
                ["تدقيق غير قابل للتعديل", "سلسلة تجزئة SHA-256 قابلة للتصدير"],
              ].map(([k, v]) => (
                <li key={k} className="flex items-center gap-1.5 rounded border border-[#1a2230] bg-[#0c1119] px-2 py-1">
                  <Icon name="check" className="h-3 w-3 shrink-0 text-[#4fd1c5]" />
                  <span className="text-[11.5px] text-[#cdd8e5]">{k}</span>
                  <span className="mono ms-auto text-[9.5px] text-[#5f7086]">{v}</span>
                </li>
              ))}
            </ul>
          </div>

          {flags.length > 0 && (
            <div className="mt-3">
              <SectionLabelTiny>أعلام هذا التشغيل ({flags.length})</SectionLabelTiny>
              <ul className="mt-1.5 space-y-1">
                {flags.map((f, i) => (
                  <li key={`${f.code}-${i}`} className="rounded border border-[#3a2a2a] bg-[#170f11] px-2 py-1">
                    <div className="flex items-center gap-1.5">
                      <Badge tone={riskTone(f.severity)}>{f.severity}</Badge>
                      <span className="mono text-[10px] text-[#ffa8ab]">{f.code}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#e0c9c9]">{f.message}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {metricsPayload.promptCache ? (
            <div className="mt-3 rounded border border-[#1e2836] bg-[#0f151d]/70 p-2">
              <SectionLabelTiny>كاش الـ prompt</SectionLabelTiny>
              <p className="mono mt-1 text-[10.5px] leading-relaxed text-[#8fa3b8]">
                نسبة البادئة الثابتة {String((metricsPayload.promptCache as { stableRatio?: number }).stableRatio ?? 0)} · بصمة{" "}
                {String((metricsPayload.promptCache as { prefixHash?: string }).prefixHash ?? "-")}
              </p>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function SectionLabelTiny({ children }: { children: React.ReactNode }) {
  return <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#5f7086]">{children}</p>;
}
