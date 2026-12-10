// Search for the Pack Verification Audit Logs tab.
// One box matches Order ID, packer / verified-by name, status, platform, scanned GTINs, items and the
// DD-MMM-YY time. Several words must all match ("ankit mismatch"). Order IDs match with or without
// '#', '-' or spaces, so "od11634", "11634" and "#OD-11634" all find the same row.
import { PackVerificationLog } from '../types';
import { fmtDateTime } from './dateFormat';

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function haystack(log: PackVerificationLog): { text: string; squashed: string } {
  const gtins = Array.isArray(log.scannedGtinsLog) ? log.scannedGtinsLog.join(' ') : '';
  const status = String(log.status || '');
  const text = [
    fmtDateTime(log.timestamp),
    log.orderId,
    log.platform,
    log.assignedPacker,
    log.verifiedByPacker,
    log.packerEmail,
    log.processedBy,
    status,
    status.replace(/_/g, ' '),
    gtins,
    log.itemsSummary,
    log.notes,
  ]
    .map((v) => String(v ?? ''))
    .join(' | ')
    .toLowerCase();
  return { text, squashed: squash(text) };
}

export function filterVerificationLogs(logs: PackVerificationLog[], query: string): PackVerificationLog[] {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return logs;
  return logs.filter((log) => {
    const h = haystack(log);
    return terms.every((t) => {
      if (h.text.includes(t)) return true;
      const st = squash(t);
      return st.length > 0 && h.squashed.includes(st);
    });
  });
}
