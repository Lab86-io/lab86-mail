/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accounts from "../accounts.js";
import type * as agentExecution from "../agentExecution.js";
import type * as agentUploads from "../agentUploads.js";
import type * as ai from "../ai.js";
import type * as aiCostAlarm from "../aiCostAlarm.js";
import type * as albatross from "../albatross.js";
import type * as albatrossAreaPulse from "../albatrossAreaPulse.js";
import type * as albatrossBrowserSessions from "../albatrossBrowserSessions.js";
import type * as albatrossChatCapture from "../albatrossChatCapture.js";
import type * as albatrossEvidence from "../albatrossEvidence.js";
import type * as albatrossIntents from "../albatrossIntents.js";
import type * as albatrossModel from "../albatrossModel.js";
import type * as albatrossNotifications from "../albatrossNotifications.js";
import type * as albatrossReplies from "../albatrossReplies.js";
import type * as albatrossRoutines from "../albatrossRoutines.js";
import type * as albatrossStepRuns from "../albatrossStepRuns.js";
import type * as albatrossThreads from "../albatrossThreads.js";
import type * as albatrossWork from "../albatrossWork.js";
import type * as albatrossWorkV2 from "../albatrossWorkV2.js";
import type * as boards from "../boards.js";
import type * as briefEvents from "../briefEvents.js";
import type * as briefJobState from "../briefJobState.js";
import type * as briefJobs from "../briefJobs.js";
import type * as briefPreparations from "../briefPreparations.js";
import type * as calendarData from "../calendarData.js";
import type * as calendarSync from "../calendarSync.js";
import type * as classifier from "../classifier.js";
import type * as cloudFiles from "../cloudFiles.js";
import type * as contacts from "../contacts.js";
import type * as content from "../content.js";
import type * as contentSchema from "../contentSchema.js";
import type * as correspondents from "../correspondents.js";
import type * as crons from "../crons.js";
import type * as dailyReports from "../dailyReports.js";
import type * as deadAccounts from "../deadAccounts.js";
import type * as documentAssets from "../documentAssets.js";
import type * as documents from "../documents.js";
import type * as encryptionRotation from "../encryptionRotation.js";
import type * as fileLibrary from "../fileLibrary.js";
import type * as googleDirect from "../googleDirect.js";
import type * as googlePush from "../googlePush.js";
import type * as googlePushSchema from "../googlePushSchema.js";
import type * as googleSecurity from "../googleSecurity.js";
import type * as jev from "../jev.js";
import type * as lib from "../lib.js";
import type * as liveMail from "../liveMail.js";
import type * as mailAttachments from "../mailAttachments.js";
import type * as mailBodies from "../mailBodies.js";
import type * as mailAgents from "../mailAgents.js";
import type * as mailCorpus from "../mailCorpus.js";
import type * as mailOneTimeCodes from "../mailOneTimeCodes.js";
import type * as mailOutbox from "../mailOutbox.js";
import type * as mailRepair from "../mailRepair.js";
import type * as mcp from "../mcp.js";
import type * as mcpSync from "../mcpSync.js";
import type * as mobile from "../mobile.js";
import type * as narrative from "../narrative.js";
import type * as narrativeSchema from "../narrativeSchema.js";
import type * as oauthCompletions from "../oauthCompletions.js";
import type * as obligationViews from "../obligationViews.js";
import type * as obligations from "../obligations.js";
import type * as officeDocuments from "../officeDocuments.js";
import type * as operations from "../operations.js";
import type * as opsHealth from "../opsHealth.js";
import type * as personalDetails from "../personalDetails.js";
import type * as rateLimits from "../rateLimits.js";
import type * as retention from "../retention.js";
import type * as secureDetails from "../secureDetails.js";
import type * as smart from "../smart.js";
import type * as speedRollups from "../speedRollups.js";
import type * as standingOrders from "../standingOrders.js";
import type * as suggestions from "../suggestions.js";
import type * as userData from "../userData.js";
import type * as users from "../users.js";
import type * as widgetSessions from "../widgetSessions.js";
import type * as workCompletion from "../workCompletion.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accounts: typeof accounts;
  agentExecution: typeof agentExecution;
  agentUploads: typeof agentUploads;
  ai: typeof ai;
  aiCostAlarm: typeof aiCostAlarm;
  albatross: typeof albatross;
  albatrossAreaPulse: typeof albatrossAreaPulse;
  albatrossBrowserSessions: typeof albatrossBrowserSessions;
  albatrossChatCapture: typeof albatrossChatCapture;
  albatrossEvidence: typeof albatrossEvidence;
  albatrossIntents: typeof albatrossIntents;
  albatrossModel: typeof albatrossModel;
  albatrossNotifications: typeof albatrossNotifications;
  albatrossReplies: typeof albatrossReplies;
  albatrossRoutines: typeof albatrossRoutines;
  albatrossStepRuns: typeof albatrossStepRuns;
  albatrossThreads: typeof albatrossThreads;
  albatrossWork: typeof albatrossWork;
  albatrossWorkV2: typeof albatrossWorkV2;
  boards: typeof boards;
  briefEvents: typeof briefEvents;
  briefJobState: typeof briefJobState;
  briefJobs: typeof briefJobs;
  briefPreparations: typeof briefPreparations;
  calendarData: typeof calendarData;
  calendarSync: typeof calendarSync;
  classifier: typeof classifier;
  cloudFiles: typeof cloudFiles;
  contacts: typeof contacts;
  content: typeof content;
  contentSchema: typeof contentSchema;
  correspondents: typeof correspondents;
  crons: typeof crons;
  dailyReports: typeof dailyReports;
  deadAccounts: typeof deadAccounts;
  documentAssets: typeof documentAssets;
  documents: typeof documents;
  encryptionRotation: typeof encryptionRotation;
  fileLibrary: typeof fileLibrary;
  googleDirect: typeof googleDirect;
  googlePush: typeof googlePush;
  googlePushSchema: typeof googlePushSchema;
  googleSecurity: typeof googleSecurity;
  jev: typeof jev;
  lib: typeof lib;
  liveMail: typeof liveMail;
  mailAttachments: typeof mailAttachments;
  mailBodies: typeof mailBodies;
  mailAgents: typeof mailAgents;
  mailCorpus: typeof mailCorpus;
  mailOneTimeCodes: typeof mailOneTimeCodes;
  mailOutbox: typeof mailOutbox;
  mailRepair: typeof mailRepair;
  mcp: typeof mcp;
  mcpSync: typeof mcpSync;
  mobile: typeof mobile;
  narrative: typeof narrative;
  narrativeSchema: typeof narrativeSchema;
  oauthCompletions: typeof oauthCompletions;
  obligationViews: typeof obligationViews;
  obligations: typeof obligations;
  officeDocuments: typeof officeDocuments;
  operations: typeof operations;
  opsHealth: typeof opsHealth;
  personalDetails: typeof personalDetails;
  rateLimits: typeof rateLimits;
  retention: typeof retention;
  secureDetails: typeof secureDetails;
  smart: typeof smart;
  speedRollups: typeof speedRollups;
  standingOrders: typeof standingOrders;
  suggestions: typeof suggestions;
  userData: typeof userData;
  users: typeof users;
  widgetSessions: typeof widgetSessions;
  workCompletion: typeof workCompletion;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
