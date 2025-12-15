const express = require('express');
const cors = require('cors');
const lighthouse = require('lighthouse').default;
const chromeLauncher = require('chrome-launcher');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const pdf = require('html-pdf');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static('public'));
app.use('/report', express.static(path.join(__dirname, 'report')));

// Helpers
const extractHostname = url => {
  try { return new URL(url).hostname; } catch { return null; }
};

const isGreenHost = async domain => {
  try {
    const res = await axios.get(`https://api.thegreenwebfoundation.org/greencheck/${domain}`);
    return res.data.green;
  } catch {
    return false;
  }
};

// New function to get suggestions based on page weight
const getSuggestions = (totalBytes) => {
  const suggestions = [];
  const minPageWeightKB = 500;
  const maxPageWeightKB = 1500;
  const totalKb = totalBytes / 1024;
  
  // Base recommendations that are always shown
  suggestions.push(
    'Use a CDN and Caching: A Content Delivery Network (CDN) and caching can significantly reduce data transfer.',
    'Choose Efficient Fonts: Use system fonts or self-host optimized font files to avoid large font transfers.',
    'Choose Green Hosting: Select a hosting provider that uses renewable energy sources.'
  );

  // Recommendations based on page weight thresholds
  if (totalKb > maxPageWeightKB) {
    suggestions.push(
      'Optimize Images and Videos: Use compression tools, choose modern formats like WebP, and resize images to their display dimensions.',
      'Minify Files: Minify your CSS, JavaScript, and HTML to remove unnecessary characters and white space.',
      'Remove Unused Code: Regularly audit your site to remove unused code, plugins, or themes.'
    );
  } else if (totalKb > minPageWeightKB) {
    suggestions.push(
      'Consider Optimizing Images: Use compression tools and resize images for better performance.',
      'Consider Minifying Files: Small optimizations to your CSS and JavaScript can help reduce page weight.'
    );
  } else {
    suggestions.push('Your page weight is well optimized. Great job!');
  }
  
  return suggestions;
};

// Main route
app.post('/audit', async (req, res) => {
  const { url } = req.body;
  const hostname = extractHostname(url);
  if (!hostname) return res.status(400).json({ error: 'Invalid URL' });

  try {
    const chrome = await chromeLauncher.launch({ chromeFlags: ['--headless'] });
    const options = { port: chrome.port, output: 'html', logLevel: 'info' };
    const result = await lighthouse(url, options);

    const reportHtml = result.report;
    const totalBytes = result.lhr.audits['total-byte-weight'].numericValue;
    const performanceScore = Math.round(result.lhr.categories.performance.score * 100);
    const green = await isGreenHost(hostname);
    
    let co2e = 0;
    let carbonRating = 'N/A';

    // Call the Website Carbon API, with a specific try...catch block
    try {
      const carbonApiUrl = `https://api.websitecarbon.com/data?bytes=${totalBytes}&green=${green ? 1 : 0}`;
      const carbonApiResponse = await axios.get(carbonApiUrl);
      const carbonData = carbonApiResponse.data;

      co2e = carbonData.gco2e;
      carbonRating = carbonData.rating;
    } catch (apiError) {
      console.error('Failed to fetch data from Website Carbon API. Using fallback values:', apiError.message);
      // Fallback values in case of API failure
      co2e = null;
      carbonRating = 'N/A';
    }

    // Hardcoded scores for demonstration, you can adjust as needed
    const co2Score = co2e !== null && co2e < 0.5 ? 100 : co2e !== null && co2e < 1 ? 70 : 40;
    const greenScore = Math.round(
      (performanceScore * 0.4) +
      (green ? 100 * 0.3 : 0) +
      (co2Score * 0.3)
    );
    
    // Get suggestions based on page weight
    const suggestions = getSuggestions(totalBytes);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const htmlPath = `report/html/report-${timestamp}.html`;
    const pdfPath = `report/pdf/report-${timestamp}.pdf`;

    // Map suggestions to list items for display
    const suggestionsHtml = suggestions.map(suggestion => `<li>${suggestion}</li>`).join('');

    const customHtml = `
      <html>
      <head>
        <title>Audit Report</title>
        <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
        <style>
          body {
            font-family: sans-serif;
            padding: 2rem;
            max-width: 900px;
            margin: 0 auto;
            text-align: center;
          }
          h1, h2, p, ul {
            text-align: left;
          }
          canvas {
            max-width: 800px;
            margin: 0 auto;
          }
          .lighthouse-container {
            text-align: left;
            margin: 0 auto;
            margin-top: 50px;
          }
          .lh-header-container {
            position: relative !important;
          }
          .lh-root {
            padding-top: 0 !important;
          }
        </style>
      </head>
      <body>
        <h1>Website Carbon & Performance Audit</h1>
        <p><strong>URL:</strong> ${url}</p>
        <p><strong>Green Hosting:</strong> ${green ? 'Yes 🌿' : 'No ❌'}</p>
        <p><strong>Total Page Weight:</strong> ${(totalBytes / 1024).toFixed(2)} KB</p>
        <p><strong>Estimated CO₂ per Pageview:</strong> ${co2e !== null ? co2e.toFixed(2) + ' grams' : 'N/A'}</p>
        <p><strong>Carbon Rating:</strong> ${carbonRating}</p>
        
        <h2>🌿 Green Score: ${greenScore}/100</h2>
        <p><strong>Performance Score:</strong> ${performanceScore}</p>
        
        <h2>Recommendations for Improving Carbon Footprint:</h2>
        <ul>
          ${suggestionsHtml}
        </ul>

        <canvas id="auditChart" width="800" height="400"></canvas>

        <script>
          const ctx = document.getElementById('auditChart').getContext('2d');
          new Chart(ctx, {
            type: 'bar',
            data: {
              labels: ['Performance', 'Green Hosting', 'CO₂ Score'],
              datasets: [{
                label: 'Audit Metrics',
                data: [${performanceScore}, ${green ? 100 : 0}, ${co2Score}],
                backgroundColor: ['#4caf50', '#2196f3', '#f44336']
              }]
            },
            options: {
              scales: {
                y: { beginAtZero: true, max: 100 }
              }
            }
          });
        </script>
        
        <hr>
        <h2>Lighthouse Report</h2>
        <div class="lighthouse-container">
          ${reportHtml}
        </div>
      </body>
      </html>
    `;

    fs.writeFileSync(htmlPath, customHtml);

    pdf.create(customHtml).toFile(pdfPath, (err) => {
      if (err) {
        console.error('PDF generation failed:', err);
        return res.status(500).json({ error: 'PDF generation failed' });
      }
      res.json({ htmlPath: '/' + htmlPath, pdfPath: '/' + pdfPath });
    });
  } catch (err) {
    console.error('Audit failed:', err);
    res.status(500).json({ error: 'Audit failed' });
  }
});

app.listen(PORT, () => {
  console.log(`✅ Server running at http://localhost:${PORT}`);
});