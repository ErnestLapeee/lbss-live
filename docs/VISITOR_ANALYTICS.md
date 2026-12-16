# Visitor analytics

An administrator can open **Analytics** and choose a date range in Riga time. Both dates are inclusive. Select a country on the map or in the country list to filter traffic, content rankings and sessions. The country breakdown always shows the whole date range so another country can be selected. The separate lifetime profile counters are independent of these filters.

## Reading the counts

- A visit starts in a browser tab or after 30 minutes without recorded activity. Visitors can open several tabs, block JavaScript or hide their referrer. Treat visits as estimates.
- A page view records a visible navigation, including a refresh. Fetches, hidden preloads and background live-score updates do not send page views. A tab change adds an open to the relevant statistic without another page view.
- Profile eye counters have their own 30-minute deduplication. Analytics reports every visible navigation to that profile. A record name or link disappears from the report if the entity becomes unavailable.
- The report reads the original daily totals alongside the new data. Earlier counts lack country, record and session details and appear under Unknown.
- A shared session includes only activity after the visitor chooses to share, starting with the current page. Visitors can change this in the footer. The elapsed time spans the first and last recorded actions within the filters. It cannot measure time spent on the final page. The panel shows the first 100 actions per session.
- The browser retains the sharing choice locally. The random per-tab key for shared paths rotates after 30 minutes of inactivity or 24 hours. The key is never returned by the reporting endpoint. The API filters out records older than 30 days and cleans up on startup and hourly. Backup version 6 includes daily aggregates and excludes session events. Restoring a backup clears session paths.

## Operations

The website reads Railway's X-Real-IP only on the server and uses a local IPv4/IPv6 lookup. Only the two-letter country code travels over the private API connection. Keep INTERNAL_API_URL on the private network. The API ignores country hints received through the public Railway edge. Analytics stores no addresses, raw referral URLs, search parameters or user-agent strings. Hosting infrastructure can have its own access logs.

Country estimates reflect the network exit and can be affected by VPNs, proxies or IP reassignments. A missing address, unmapped network or unavailable database yields Unknown. If every new visit is Unknown, check the website logs for a country database warning, verify the edge header and check the internal API URL. Avoid logging addresses during diagnosis.

The database ships with the web package and has no runtime update job. Refresh the pinned dataset and lockfile during dependency maintenance, verifying the MMDB path and country_code format when changing providers. Run the web lookup tests and the PostgreSQL integration suite before deployment.

Country data uses [IP Location DB](https://github.com/sapics/ip-location-db) and [NRO](https://www.nro.net/) statistics. The interactive map uses [MapSVG](https://mapsvg.com/maps/world) through [SVG Maps](https://github.com/VictorCazanave/svg-maps/tree/master/packages/world), with colours and controls adapted for LBSS under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
