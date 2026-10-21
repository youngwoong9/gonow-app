import { create } from 'zustand';

interface AppointmentStatusState {
  participantsVersion: Record<number, number>;
  deletedAppointmentId: number | null;
  removedAppointmentId: number | null;
  bumpParticipants: (appointmentId: number) => void;
  setDeletedAppointmentId: (id: number | null) => void;
  setRemovedAppointmentId: (id: number | null) => void;
}

export const useAppointmentStatusStore = create<AppointmentStatusState>((set) => ({
  participantsVersion: {},
  deletedAppointmentId: null,
  removedAppointmentId: null,
  bumpParticipants: (appointmentId) =>
    set((state) => ({
      participantsVersion: {
        ...state.participantsVersion,
        [appointmentId]: (state.participantsVersion[appointmentId] ?? 0) + 1,
      },
    })),
  setDeletedAppointmentId: (id) => set({ deletedAppointmentId: id }),
  setRemovedAppointmentId: (id) => set({ removedAppointmentId: id }),
}));
