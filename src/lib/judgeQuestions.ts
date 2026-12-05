/**
 * The questions the judge asks the Decisions API.
 * They live here, with no server imports, so the UI can show the exact text that the API received.
 */

export const OUTCOME_QUESTION = "Which single outcome best describes how the search ended?";

export const RESULTS_VISIBLE_QUESTION =
  "Does the final page show search results or an entity record that includes a business whose name contains the searched business name?";

export const SITE_STOPPED_QUESTION = "Did the website itself stop the search, as opposed to the agent failing on a working page or the search succeeding?";

export const SITE_STOPPED_DETAIL =
  "Count as the website stopping it: a block page, access denied, a CAPTCHA or human-verification step, a rate limit, a login or payment wall, an outage, a search request that came back 403, 429, 5xx or as a bot-protection challenge, and page scripts the site refused so the form cannot work.";
