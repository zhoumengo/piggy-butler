/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/renderer/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: require("./src/renderer/palette.json"),
      boxShadow: { card: "0 4px 16px rgba(107, 71, 60, 0.045)" },
      fontFamily: {
        sans: ['"Source Sans 3"', '"Segoe UI"', '"Microsoft YaHei UI"', "sans-serif"],
      },
    },
  },
  plugins: [],
};
