import { create } from 'zustand';

interface AppointmentStatusState {
  participantsVersion: Record<number, number>;
  bumpParticipants: (appointmentId: number) => void;
}

export const useAppointmentStatusStore = create<AppointmentStatusState>((set) => ({
  participantsVersion: {},
  bumpParticipants: (appointmentId) =>
    set((state) => ({
      participantsVersion: {
        ...state.participantsVersion,
        [appointmentId]: (state.participantsVersion[appointmentId] ?? 0) + 1,
      },
    })),
}));
