import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { getErrorMessage } from '../services/api';
import { fiberOdpApi } from '../services/endpoints';
import { toast } from '../stores/toastStore';
import type { FiberOdp } from '../types';

export interface FiberOdpModalProps {
  open: boolean;
  onClose: () => void;
  /** Coordinates picked on the map for a new ODP. */
  lat: number;
  lng: number;
  /** When set the modal switches to "edit an existing ODP" mode. */
  editing: FiberOdp | null;
  onSaved: () => void;
}

/** Suggest a readable default name from the picked coordinate. */
function suggestName(lat: number, lng: number) {
  return `ODP-${lat.toFixed(5)}-${lng.toFixed(5)}`;
}

export function FiberOdpModal({ open, onClose, lat, lng, editing, onSaved }: FiberOdpModalProps) {
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');
  const [notes, setNotes] = useState('');
  const [editLat, setEditLat] = useState('');
  const [editLng, setEditLng] = useState('');
  const [saving, setSaving] = useState(false);

  // Reset the form whenever the modal opens for a new target.
  useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setCapacity(editing.capacity ? String(editing.capacity) : '');
      setNotes(editing.notes ?? '');
      setEditLat(String(editing.lat));
      setEditLng(String(editing.lng));
    } else {
      setName(suggestName(lat, lng));
      setCapacity('');
      setNotes('');
      setEditLat(String(lat));
      setEditLng(String(lng));
    }
  }, [open, editing, lat, lng]);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error('Nama ODP wajib diisi');
      return;
    }
    const parsedLat = Number(editLat);
    const parsedLng = Number(editLng);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      toast.error('Koordinat tidak valid');
      return;
    }

    const payload = {
      name: trimmed,
      lat: parsedLat,
      lng: parsedLng,
      capacity: capacity ? Number(capacity) : null,
      notes: notes.trim() || null,
    };

    setSaving(true);
    try {
      if (editing) {
        await fiberOdpApi.update(editing.id, payload);
        toast.success('ODP diperbarui');
      } else {
        await fiberOdpApi.create(payload);
        toast.success('ODP ditambahkan');
      }
      onSaved();
      onClose();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? `Edit ODP — ${editing.name}` : 'Tambah ODP di titik ini'}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button size="sm" variant="secondary" type="button" onClick={onClose}>
            Batal
          </Button>
          <Button size="sm" variant="primary" type="button" loading={saving} onClick={() => void save()}>
            {editing ? 'Perbarui' : 'Simpan ODP'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">Nama ODP</label>
          <input
            className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ODP-ANGGREK-04"
            autoFocus
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Latitude</label>
            <input
              className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
              value={editLat}
              onChange={(e) => setEditLat(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Longitude</label>
            <input
              className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
              value={editLng}
              onChange={(e) => setEditLng(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">
            Kapasitas port (opsional)
          </label>
          <input
            type="number"
            min={1}
            max={288}
            className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            placeholder="8"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">Catatan (opsional)</label>
          <textarea
            rows={2}
            className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="ODP di depan gang Melati"
          />
        </div>

        <p className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-500">
          ODP akan muncul di peta pada koordinat ini dan bisa ditarik kabel FO ke rumah pelanggan.
        </p>
      </div>
    </Modal>
  );
}
