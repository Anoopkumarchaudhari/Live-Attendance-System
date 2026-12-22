import * as Application from 'expo-application';
import { Platform } from 'react-native';
import type { AppPlatform } from '@liveattendance/shared';

/**
 * Which build this is, as the phone itself reports it: Android's versionCode, iOS's
 * build number, both set from app.config.ts. Read from the installed app rather than
 * from the JavaScript bundle, so an over-the-air update can never make the app believe
 * it is a different native build than the one installed.
 */
export const PLATFORM: AppPlatform = Platform.OS === 'ios' ? 'ios' : 'android';

const parsed = Number(Application.nativeBuildVersion ?? '');
/** 0 when the phone can't say (a development client): treated as "too old for nothing". */
export const BUILD = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
