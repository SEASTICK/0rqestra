const input = document.getElementById("name");
const output = document.getElementById("greeting");

async function greet() {
  const name = input.value;
  const url = name ? `/api/hello?name=${encodeURIComponent(name)}` : "/api/hello";
  try {
    const res = await fetch(url);
    const body = await res.json();
    output.textContent = res.ok ? body.message : `Error: ${body.error}`;
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
  }
}

document.getElementById("greet").addEventListener("click", greet);
input.addEventListener("keydown", (e) => { if (e.key === "Enter") greet(); });
