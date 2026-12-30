# Physiotherapy Exercise Timer

A client-side exercise timer built with plain HTML, CSS, and vanilla JavaScript. It uses browser speech, audio, microphone, and screen wake lock APIs. No build step or external dependencies are required.

Speech output prefers a feminine-sounding English voice available from the browser or operating system. Voice names and availability vary by device. Use **Voice: On/Off** at the top to enable or disable voice commands and spoken prompts. Timer chimes remain available when voice is off.

## Run locally

1. Put `index.html`, `style.css`, `app.js`, and `audioVoice.js` in the same folder.
2. From that folder, run `python3 -m http.server 8000`.
3. Open `http://localhost:8000` in a supported browser and select **Start Session**.

Stop the server with `Ctrl+C`. `localhost` is treated as a secure context by modern browsers. Opening the HTML file directly may prevent some browser APIs from working.

## Host on GitHub Pages

1. Create a GitHub repository and add these files to its root.
2. In the repository, open **Settings**, then **Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select the `main` branch and `/ (root)`, then save.
4. Open the published Pages URL after deployment completes.

GitHub Pages serves the site over HTTPS. Mobile browsers require HTTPS for microphone and Screen Wake Lock permissions. Browser support for SpeechRecognition varies. On-screen buttons provide exercise mode selection, confirmation, hold, redo, and next exercise controls, with or without voice. Screen taps and the Spacebar can also start a hold.

When updating JavaScript or CSS, change the asset version in `index.html` so browsers do not mix the updated page with cached older files.
