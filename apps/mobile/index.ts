/**
 * The app's entry. The background tasks come first: when the phone starts Vision with no
 * screen (the office geofence, the periodic check), they must already be defined by the
 * time the bundle has loaded. See src/auto/tasks.ts.
 */
import './src/auto/tasks';
import 'expo-router/entry';
