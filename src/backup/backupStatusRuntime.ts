export interface BackupStatusRequestRef {
  current: number;
}

export function cancelBackupStatusRequest(
  requestRef: BackupStatusRequestRef,
  setLoading: (loading: boolean) => void,
) {
  requestRef.current += 1;
  setLoading(false);
}
