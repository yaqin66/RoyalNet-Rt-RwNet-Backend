import { useEffect, useState } from 'react';
import { activityApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { ActivityLog } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { formatDateTime } from '../utils/format';
import { toast } from '../stores/toastStore';

export function ActivityPage() {
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await activityApi.list();
        setLogs(res.data.data);
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, []);

  return (
    <div>
      <PageHeader title="Log Aktivitas" subtitle="Jejak audit aksi admin dan sistem" />

      <div className="card">
        {loading ? (
          <Spinner />
        ) : logs.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">Belum ada aktivitas.</p>
        ) : (
          <ol className="relative space-y-6 border-l border-slate-200 pl-6">
            {logs.map((log) => (
              <li key={log.id} className="relative">
                <span className="absolute -left-[31px] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-brand-500" />
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-medium text-slate-800">
                    {log.action.replaceAll('_', ' ')}
                    {log.entity ? <span className="text-slate-500"> · {log.entity}</span> : null}
                  </p>
                  <span className="text-xs text-slate-400">{formatDateTime(log.createdAt)}</span>
                </div>
                <p className="text-xs text-slate-500">oleh {log.actor}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
