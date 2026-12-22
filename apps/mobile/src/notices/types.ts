/** GET /me/notices: what the Today screen puts above the day. */
export interface Notices {
  today: string;
  timezone: string;
  /** Announcements not yet read. */
  unread: number;
  /** The most recent urgent announcement not yet read, if any. */
  announcement: { id: string; title: string; body: string; writtenBy: string } | null;
  /** Holidays today and in the next two days. */
  holidays: { id: string; date: string; name: string; isPaid: boolean; daysAway: number }[];
  /** A day with no check-out that the owner wants a leaving time for. */
  checkoutAsk: { attendanceId: string; workDate: string; firstIn: string | null } | null;
}

/** GET /me/announcements */
export interface Announcement {
  id: string;
  title: string;
  body: string;
  urgent: boolean;
  startsOn: string;
  endsOn: string;
  writtenBy: string;
  updatedAt: string;
  expired: boolean;
  readAt: string | null;
}

export interface AnnouncementsResponse {
  today: string;
  announcements: Announcement[];
}
