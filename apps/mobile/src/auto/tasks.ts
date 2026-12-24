import * as BackgroundTask from 'expo-background-task';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { backgroundCheck, sendSavedPunches } from './attempt';
import { prepareNotifications } from './notify';
import { OFFICE_GEOFENCE_TASK, PERIODIC_TASK, QUEUE_TASK } from './registration';

/**
 * THE BACKGROUND TASKS, defined at the top level of the bundle. Android and iOS start the
 * JavaScript with no screen when a geofence fires or the periodic check is due, and only
 * tasks defined while the bundle loads can be found. That is why this file is imported
 * first by the entry file (index.ts), before Expo Router, and must stay free of React.
 */

void prepareNotifications();

TaskManager.defineTask(OFFICE_GEOFENCE_TASK, async ({ data, error }) => {
  if (error) return;
  const event = data as { eventType?: Location.GeofencingEventType } | undefined;
  if (event?.eventType === Location.GeofencingEventType.Enter) {
    await backgroundCheck('geofence');
  }
});

TaskManager.defineTask(PERIODIC_TASK, async () => {
  await backgroundCheck('periodic');
  return BackgroundTask.BackgroundTaskResult.Success;
});

TaskManager.defineTask(QUEUE_TASK, async () => {
  await sendSavedPunches();
  return BackgroundTask.BackgroundTaskResult.Success;
});
