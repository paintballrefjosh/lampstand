import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

const BUTTON = "inline-flex items-center gap-1 rounded-md border px-3 py-1.5";
const ON = `${BUTTON} border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900`;
const OFF = `${BUTTON} border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400`;

/** Previous and next under a list drawn by the server. A direction with no address is shown, but is not a link. */
export function Pager({ label, summary, previous, next }: { label: string; summary: string; previous: string | null; next: string | null }) {
  return (
    <nav aria-label={label} className="mt-4 flex flex-wrap items-center gap-3 text-sm">
      <p className="text-slate-600 dark:text-slate-400">{summary}</p>
      <div className="ml-auto flex items-center gap-2">
        {previous ? (
          <Link href={previous} className={ON}>
            <ChevronLeft className="h-4 w-4" aria-hidden /> Previous
          </Link>
        ) : (
          <span className={OFF}>
            <ChevronLeft className="h-4 w-4" aria-hidden /> Previous
          </span>
        )}
        {next ? (
          <Link href={next} className={ON}>
            Next <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        ) : (
          <span className={OFF}>
            Next <ChevronRight className="h-4 w-4" aria-hidden />
          </span>
        )}
      </div>
    </nav>
  );
}
