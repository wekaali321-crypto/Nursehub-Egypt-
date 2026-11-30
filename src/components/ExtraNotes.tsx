import { useEffect, useState } from "react";

/**
 * Extra nursing notes for short reference pages (drugs, prescriptions, ER/ICU/pediatric medications).
 * Static JSON on Cloudflare (public/extra/<kind>.json), not Supabase. The crawler HTML (functions/[[path]].js)
 * renders the same notes, so visitors and search engines see the same page.
 */
export type ExtraKind = "drug" | "rx" | "med";
export interface ExtraNote { o?: string; n?: string[]; t?: string[] }

const cache: Partial<Record<ExtraKind, Promise<Record<string, ExtraNote>>>> = {};
export function fetchExtra(kind: ExtraKind): Promise<Record<string, ExtraNote>> {
  cache[kind] ??= fetch(`/extra/${kind}.json`)
    .then((r) => (r.ok && !(r.headers.get("content-type") || "").includes("text/html") ? r.json() : {}))
    .catch(() => ({}));
  return cache[kind]!;
}

export default function ExtraNotes({ kind, id }: { kind: ExtraKind; id?: string | null }) {
  const [note, setNote] = useState<ExtraNote | null>(null);
  useEffect(() => {
    let live = true;
    setNote(null);
    if (id) void fetchExtra(kind).then((all) => { if (live) setNote(all[id] ?? null); });
    return () => { live = false; };
  }, [kind, id]);
  if (!note || (!note.o && !note.n?.length && !note.t?.length)) return null;
  return (
    <section dir="rtl" lang="ar" className="mt-6 rounded-2xl border border-teal-100 bg-teal-50/40 p-5 dark:border-teal-900/40 dark:bg-teal-950/20">
      <h2 className="mb-3 border-s-4 border-nh-teal ps-3 text-lg font-black text-nh-navy dark:text-white">شرح تمريضي مبسّط</h2>
      {note.o && <p className="mb-3 leading-8 text-slate-700 dark:text-slate-300">{note.o}</p>}
      {!!note.n?.length && (
        <>
          <h3 className="mb-1 font-bold text-slate-800 dark:text-slate-100">دور الممرض</h3>
          <ul className="mb-3 list-disc space-y-1 pe-1 ps-5 leading-7 text-slate-700 dark:text-slate-300">{note.n.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </>
      )}
      {!!note.t?.length && (
        <>
          <h3 className="mb-1 font-bold text-slate-800 dark:text-slate-100">تثقيف المريض</h3>
          <ul className="list-disc space-y-1 pe-1 ps-5 leading-7 text-slate-700 dark:text-slate-300">{note.t.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </>
      )}
    </section>
  );
}
