import { useEffect, useState } from 'react';
import { jobApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { MikrotikJobRecord } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { formatDateTime } from '../utils/format';
import { toast } from '../stores/toastStore';

/**
 * Human-readable labels for `MikrotikJobType` (prisma/schema.prisma).
 *
 * Every enum member must appear here — an unmapped type renders as the raw
 * SCREAMING_CASE string in the Jobs table, which is how SYNC_PROFILE and
 * DELETE_PROFILE used to show up after the package-profile sync feature landed.
 * `Record<MikrotikJobType, string>` (below) makes that omission a compile error
 * instead of a cosmetic surprise.
 */
export type MikrotikJobType =
  | 'CREATE_SECRET'
  | 'UPDATE_PROFILE'
  | 'DISCONNECT_SESSION'
  | 'SET_PROFILE_AND_DISCONNECT'
  | 'SYNC_PROFILE'
  | 'DELETE_PROFILE';

const JOB_TYPE_LABEL: Record<MikrotikJobType, string> = {
  CREATE_SECRET: 'Buat Secret PPPoE',
  UPDATE_PROFILE: 'Ubah Profil',
  DISCONNECT_SESSION: 'Putus Sesi Aktif',
  SET_PROFILE_AND_DISCONNECT: 'Ubah Profil + Putus Sesi',
  SYNC_PROFILE: 'Sinkron Profil Paket',
  DELETE_PROFILE: 'Hapus Profil Paket',
};

/** Label for a job type, falling back to the raw value for unknown types. */
function jobTypeLabel(jobType: string): string {
  return JOB_TYPE_LABEL[jobType as MikrotikJobType] ?? jobType;
}

export function JobsPage() {
  const [jobs, setJobs] = useState<MikrotikJobRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const res = await jobApi.list();
      setJobs(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div>
      <PageHeader
        title="Antrean Router MikroTik"
        subtitle="Status pekerjaan BullMQ dengan retry exponential backoff (5x, mulai 5 menit)"
        actions={
          <Button variant="secondary" onClick={() => void load()}>
            Muat Ulang
          </Button>
        }
      />

      <div className="table-wrap">
        {loading ? (
          <Spinner />
        ) : jobs.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">Belum ada pekerjaan router.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Jenis Pekerjaan</th>
                <th>Percobaan</th>
                <th>Status</th>
                <th>Error Terakhir</th>
                <th>Dibuat</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td className="font-medium text-slate-900">{jobTypeLabel(job.jobType)}</td>
                  <td className="text-xs">
                    {job.attempts} / {job.maxAttempts}
                  </td>
                  <td>
                    <Badge status={job.status}>
                      {job.status === 'QUEUED'
                        ? 'Menunggu'
                        : job.status === 'PROCESSING'
                          ? 'Diproses'
                          : job.status === 'DONE'
                            ? 'Selesai'
                            : 'Gagal'}
                    </Badge>
                  </td>
                  <td className="max-w-xs truncate text-xs text-red-600" title={job.lastError ?? ''}>
                    {job.lastError ?? '-'}
                  </td>
                  <td className="text-xs">{formatDateTime(job.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
