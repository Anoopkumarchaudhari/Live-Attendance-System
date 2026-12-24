import { useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../../src/api/client';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import type { AnnouncementsResponse } from '../../src/notices/types';
import { Banner, Body, Card, Loading, Screen } from '../../src/ui/components';
import { Icon } from '../../src/ui/icons';
import { formatWorkDate } from '../../src/ui/format';
import { colors, fonts, space } from '../../src/ui/theme';

/**
 * Notices from the company: current ones first, then those that ended in the last 30
 * days. Opening the list marks what is on it as read, as reading the website's list does.
 */
export default function Announcements() {
  const list = useApiData<AnnouncementsResponse>('/me/announcements', { keep: true });
  const marked = useRef(new Set<string>());

  useEffect(() => {
    for (const item of list.data?.announcements ?? []) {
      if (item.readAt || item.expired || marked.current.has(item.id)) continue;
      marked.current.add(item.id);
      // Best effort: a receipt that fails is sent again the next time the list opens.
      api(`/me/announcements/${item.id}/read`, { method: 'POST' }).catch(() => {
        marked.current.delete(item.id);
      });
    }
  }, [list.data]);

  if (!list.data && list.loading) return <Loading />;

  const items = list.data?.announcements ?? [];
  return (
    <Screen onRefresh={() => void list.reload()} refreshing={list.loading}>
      {list.error ? <Banner tone="error">{messageOf(list.error)}</Banner> : null}
      {list.data && items.length === 0 ? (
        <View style={styles.empty}>
          <View style={styles.emptyIcon}>
            <Icon name="bell" size={28} strokeWidth={2} color={colors.ink2} />
          </View>
          <Text style={styles.emptyText}>No notifications</Text>
        </View>
      ) : null}
      {items.map((item) => (
        <Card key={item.id}>
          <View style={styles.top}>
            {item.urgent && !item.expired ? <Text style={styles.urgent}>Important</Text> : null}
            {!item.readAt && !item.expired ? <Text style={styles.fresh}>New</Text> : null}
            {item.expired ? <Text style={styles.ended}>Ended</Text> : null}
          </View>
          <Text style={styles.heading}>{item.title}</Text>
          <Body>{item.body}</Body>
          <Text style={styles.meta}>
            {item.writtenBy} · {formatWorkDate(item.startsOn)} – {formatWorkDate(item.endsOn)}
          </Text>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  empty: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, paddingBottom: 80 },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.ink },
  meta: { fontFamily: fonts.body, fontSize: 13, color: colors.ink2 },
  top: { flexDirection: 'row', gap: space.sm },
  heading: { fontSize: 17, fontFamily: fonts.bodyBold, color: colors.ink },
  urgent: { fontSize: 13, fontFamily: fonts.bodyBold, color: colors.absent, textTransform: 'uppercase' },
  fresh: { fontSize: 13, fontFamily: fonts.bodyBold, color: colors.brandInk, textTransform: 'uppercase' },
  ended: { fontSize: 13, fontFamily: fonts.bodyBold, color: colors.ink3, textTransform: 'uppercase' },
});
