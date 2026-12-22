import { useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { api } from '../src/api/client';
import { messageOf } from '../src/api/errors';
import { useApiData } from '../src/api/useApiData';
import type { AnnouncementsResponse } from '../src/notices/types';
import { Banner, Body, Button, Card, Loading, Screen, Title } from '../src/ui/components';
import { formatWorkDate } from '../src/ui/format';
import { colors, space } from '../src/ui/theme';

/**
 * Notices from the company: current ones first, then those that ended in the last 30
 * days. Opening the list marks what is on it as read, as reading the website's list does.
 */
export default function Announcements() {
  const router = useRouter();
  const list = useApiData<AnnouncementsResponse>('/me/announcements');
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
      <Button label="‹ Back" variant="secondary" onPress={() => router.back()} />
      <Title>Notices</Title>
      {list.error ? <Banner tone="error">{messageOf(list.error)}</Banner> : null}
      {list.data && items.length === 0 ? <Body muted>There are no notices.</Body> : null}
      {items.map((item) => (
        <Card key={item.id}>
          <View style={styles.top}>
            {item.urgent && !item.expired ? <Text style={styles.urgent}>Important</Text> : null}
            {!item.readAt && !item.expired ? <Text style={styles.fresh}>New</Text> : null}
            {item.expired ? <Text style={styles.ended}>Ended</Text> : null}
          </View>
          <Text style={styles.heading}>{item.title}</Text>
          <Body>{item.body}</Body>
          <Body muted>
            {item.writtenBy} · {formatWorkDate(item.startsOn)} to {formatWorkDate(item.endsOn)}
          </Body>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', gap: space.sm },
  heading: { fontSize: 18, fontWeight: '700', color: colors.ink },
  urgent: { fontSize: 13, fontWeight: '700', color: colors.absent, textTransform: 'uppercase' },
  fresh: { fontSize: 13, fontWeight: '700', color: colors.brand, textTransform: 'uppercase' },
  ended: { fontSize: 13, fontWeight: '700', color: colors.ink3, textTransform: 'uppercase' },
});
