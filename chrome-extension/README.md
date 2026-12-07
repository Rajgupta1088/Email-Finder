# Email Finder Google Capture

## Load the Chrome helper

1. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
2. Click **Load unpacked** and select the `chrome-extension` folder in this project.
3. If the helper is already installed, click **Reload** on its card.

## Collect results automatically

1. Sign in to the local CMS, open **Email Finder → Google Search → Chrome / Paste results**, and enter your query.
2. Open **Email Finder Google Capture** from the Chrome extensions menu on the Finder tab. Set **Maximum pages per query** to 1–10. To try more searches when you are short, enter **Target emails** from 1 to 1,000.
3. Click **Start automatic capture**. Allow access to `www.google.com` when Chrome asks. If the helper closes before capture starts, reopen it and click **Start automatic capture** again.
4. The helper opens Google in a separate tab, follows results pages, and imports the captured text into Finder for **Download CSV**.

With an email target, the helper tries the original query first and automatically continues with up to six variations. It counts unique addresses found in the result text across all queries and stops at the target or when it runs out of queries. For a query with a Gmail term such as `"gmail.com"`, the target and CSV count Gmail addresses. Leave **Target emails** blank for a single query.

If Google asks for a check, complete it in the Google tab, then return to the same Finder tab and click **Resume capture**. Clicking **Resume capture** while the check is still open switches to the Google tab.

Use **Stop capture** to finish early and import the pages already collected. If you change the Finder query or leave the page before capture ends, return to Finder and use **Import captured pages**.

## Collect pages manually

1. In **Chrome / Paste results**, enter your query and click **Open Google**.
2. On the Google results tab, open **Email Finder Google Capture** from the Chrome extensions menu. Choose **Maximum pages** and click **Start capture**.
3. Keep the same Google tab and use Google's **Next** to open more result pages. Capture stops at the selected limit and skips pages already captured.
4. Switch to the local **Email Finder** tab. Open the helper again and click **Import captured pages**.

The helper reads results after you open a page. You can import the pages already captured at any point. The imported text is available in the Finder until you leave or refresh the page. Use **Download CSV** to keep the addresses.
