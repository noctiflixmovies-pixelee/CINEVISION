(() => {
  "use strict";

  const TMDB_API_KEY = "da8b836389708e0558de674492931977";
  const API_BASE = "https://api.themoviedb.org/3";
  const IMG = "https://image.tmdb.org/t/p";
  const BLOGGER_FEED = "https://cinevision-lat.blogspot.com/feeds/posts/default?alt=json-in-script&callback=handleBloggerResponse&max-results=9999999";

  const app = document.querySelector("#app");
  const searchForm = document.querySelector("#searchForm");
  const searchInput = document.querySelector("#searchInput");
  const trailerModal = document.querySelector("#trailerModal");
  const modalFrame = document.querySelector("#modalFrame");
  const toast = document.querySelector("#toast");

  const state = {
    genres: { movie: [], tv: [] },
    popularSidebarType: "movie",
    heroItems: [],
    heroIndex: 0,
    heroTimer: null,
    currentCatalog: null,
    feedItems: [],      // Contenido crudo extraído de Blogger
    enrichedItems: [],  // Contenido cruzado con TMDB
    filters: {
      genre: "",
      year: "",
      sort: "popularity.desc",
      rating: "",
    },
  };

  const navMap = {
    home: "home",
    peliculas: "peliculas",
    series: "series",
    estrenos: "estrenos",
    search: "",
    movie: "peliculas",
    tv: "series",
    genre: "",
  };

  const countries = { US: "🇺🇸", MX: "🇲🇽", ES: "🇪🇸", AR: "🇦🇷", CO: "🇨🇴", CL: "🇨🇱", PE: "🇵🇪", GB: "🇬🇧", FR: "🇫🇷", JP: "🇯🇵", KR: "🇰🇷", BR: "🇧🇷", CA: "🇨🇦", DE: "🇩🇪", IT: "🇮🇹", CN: "🇨🇳", IN: "🇮🇳" };
  const languageNames = new Intl.DisplayNames(["es"], { type: "language" });

  document.addEventListener("DOMContentLoaded", boot);

  async function boot() {
    bindGlobalEvents();
    showBootLoader();
    try {
      await loadGenres();
      await fetchAndEnrichBloggerFeed();
    } catch (err) {
      console.error(err);
      notify("Hubo un problema cargando el contenido. Revisa la red.");
    }
    route();
    window.addEventListener("hashchange", route);
  }

  function bindGlobalEvents() {
    searchForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      const query = searchInput.value.trim();
      if (!query) return;
      location.hash = `#/search?q=${encodeURIComponent(query)}`;
    });

    document.querySelector("#closeModal")?.addEventListener("click", closeTrailer);
    trailerModal?.addEventListener("click", (event) => {
      if (event.target === trailerModal) closeTrailer();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeTrailer();
    });
    window.addEventListener("scroll", () => {
      document.querySelector("#siteHeader")?.classList.toggle("is-floating", window.scrollY > 14);
    }, { passive: true });
  }

  // --- CARGA DE DATOS (BLOGGER + TMDB) ---

  function fetchAndEnrichBloggerFeed() {
    return new Promise((resolve) => {
      window.handleBloggerResponse = async (data) => {
        const items = [];
        const entries = data.feed.entry || [];
        
        entries.forEach(entry => {
          try {
            const html = entry.content.$t;
            
            // 1. Convertir saltos de línea de HTML a texto REAL antes de extraer
            let cleanHtml = html.replace(/<br\s*\/?>/gi, '\n')
                                .replace(/<\/div>/gi, '\n')
                                .replace(/<\/p>/gi, '\n');
                                
            const temp = document.createElement('div');
            temp.innerHTML = cleanHtml;
            
            const pre = temp.querySelector('.cine-data') || temp.querySelector('pre');
            let rawText = pre ? pre.textContent : temp.textContent;

            // 2. Extraer estrictamente el contenido entre las llaves { }
            const start = rawText.indexOf('{');
            const end = rawText.lastIndexOf('}');
            if (start !== -1 && end !== -1) {
              rawText = rawText.substring(start, end + 1);
            } else {
              return; 
            }

            // 3. Súper limpieza de formato (Blogger añade mucha basura invisible)
            rawText = rawText.replace(/[\u200B-\u200D\uFEFF]/g, ''); // Caracteres de ancho cero
            rawText = rawText.replace(/\u00A0/g, ' '); // Espacios duros (non-breaking spaces)
            rawText = rawText.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"); // Comillas tipográficas
            
            // 4. Limpiar los comentarios por línea (tus notas con --)
            rawText = rawText.replace(/--.*$/gm, '');
            // ELIMINADO: El limpiador de "//" se quitó porque destruía los "https://"
            
            // 4.5 AUTO-CORRECTOR DE COMAS: Si olvidaste una coma entre dos propiedades, esto la inyecta
            rawText = rawText.replace(/(["\d}\]truefalse])\s+("[^"]+"\s*:)/gi, '$1, $2');
            
            // 5. EL TRUCO FINAL: Aplanar el texto. 
            // Eliminar todos los saltos de línea evita el "SyntaxError" por strings que ocupan más de una línea.
            rawText = rawText.replace(/\r?\n|\r/g, ' ');
            
            // 6. Quitar comas huérfanas al final (ej: "a": 1, } -> "a": 1 })
            rawText = rawText.replace(/,\s*([\]}])/g, '$1'); 

            let parsed;
            try {
              // Intento principal estricto
              parsed = JSON.parse(rawText);
            } catch(e) {
              try {
                // PLAN B: Si JSON.parse falla, usamos el motor nativo relajado
                parsed = new Function("return " + rawText)();
              } catch (e2) {
                console.error("JSON Error definitivo: ", e2, "\nTexto resultante: ", rawText);
                return; // Saltamos esta peli si está completamente rota
              }
            }

            if (parsed && parsed.type) {
              items.push(parsed);
            }
          } catch (e) { 
            console.error("Error crítico analizando un post de Blogger.", e); 
          }
        });

        state.feedItems = items;
        
        if (items.length === 0) {
           notify("No se extrajeron películas. Revisa la consola (F12) para detalles.");
           resolve();
           return;
        }

        // Enriquecer con TMDB de manera paralela
        const enrichPromises = items.map(async (feedItem) => {
          const type = String(feedItem.type || "movie").toLowerCase().trim();
          if (!feedItem.tmdb) return { ...feedItem, feedData: feedItem, id: feedItem.tmdb || Math.random(), media_type: type };
          try {
            const tmdbData = await tmdb(`/${type}/${feedItem.tmdb}`, { append_to_response: "videos,credits,external_ids" });
            return { ...tmdbData, media_type: type, id: feedItem.tmdb, feedData: feedItem };
          } catch (e) {
            return { ...feedItem, media_type: type, id: feedItem.tmdb, feedData: feedItem };
          }
        });

        state.enrichedItems = (await Promise.all(enrichPromises)).filter(i => i);
        resolve();
      };

      const script = document.createElement('script');
      script.src = BLOGGER_FEED;
      document.body.appendChild(script);
    });
  }

  async function loadGenres() {
    const [movie, tv] = await Promise.all([
      tmdb("/genre/movie/list").catch(() => ({ genres: [] })),
      tmdb("/genre/tv/list").catch(() => ({ genres: [] })),
    ]);
    state.genres.movie = movie.genres || [];
    state.genres.tv = tv.genres || [];
  }

  async function tmdb(path, params = {}) {
    if (!TMDB_API_KEY) throw new Error("Falta TMDB_API_KEY");
    const url = new URL(`${API_BASE}${path}`);
    const merged = {
      api_key: TMDB_API_KEY,
      language: "es-MX",
      ...params,
    };
    Object.entries(merged).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
    });
    const response = await fetch(url.toString());
    if (!response.ok) throw new Error(`TMDB Error: ${response.status}`);
    return response.json();
  }

  // --- RUTAS Y VISTAS ---

  function route() {
    clearTimeout(state.heroTimer);
    state.heroTimer = null;
    window.scrollTo({ top: 0, behavior: "auto" });

    const raw = location.hash || "#/home";
    const withoutHash = raw.replace(/^#\/?/, "");
    const [pathPart, queryPart = ""] = withoutHash.split("?");
    const parts = pathPart.split("/").filter(Boolean);
    const page = parts[0] || "home";
    const params = new URLSearchParams(queryPart);

    setActiveNav(navMap[page] || page);

    if (page === "home") return renderHome();
    if (page === "peliculas") return renderCatalog("movie", "Películas Disponibles");
    if (page === "series") return renderCatalog("tv", "Series Disponibles");
    if (page === "estrenos") return renderCatalog("movie", "Últimos Estrenos", { sort: "recent" });
    if (page === "search") return renderSearch(params.get("q") || "");
    if (page === "genre") return renderGenre(parts[1], parts[2]);
    if (page === "movie" || page === "tv") return renderDetail(page, parts[1]);
    location.hash = "#/home";
  }

  function setActiveNav(active) {
    document.querySelectorAll("[data-nav]").forEach((node) => {
      node.classList.toggle("is-active", node.dataset.nav === active);
    });
  }

  function showBootLoader() {
    if (app) app.innerHTML = `<section class="content-block container"><div class="loading-grid">${Array.from({ length: 8 }, () => `<div><div class="skeleton poster"></div></div>`).join("")}</div></section>`;
  }

  function renderHome() {
    setCatalogDefaults();
    const allMovies = state.enrichedItems.filter(i => i.media_type === "movie");
    const allTv = state.enrichedItems.filter(i => i.media_type === "tv");
    
    // Mostramos en el Hero los 6 agregados más recientes (quitamos el .reverse() que volteaba el orden)
    state.heroItems = state.enrichedItems.slice(0, 6);
    state.heroIndex = 0;

    const homeItems = state.enrichedItems.slice(0, 16);

    app.innerHTML = `
      ${heroHTML(state.heroItems[0], 0)}
      ${homeFiltersHTML()}
      <section class="content-block container">
        <div class="layout-grid">
          <div>
            <div class="page-head"><h1 class="page-title">Agregados recientemente</h1></div>
            <div class="poster-grid">${cardsHTML(homeItems)}</div>
          </div>
          ${sidebarHTML("movie", "", allMovies, allTv)}
        </div>
      </section>
    `;
    bindHomeFilters();
    bindHero();
    bindSidebar("movie", allMovies, allTv);
    bindCards();
    bindTrailerButtons();
  }

  function setCatalogDefaults() {
    state.filters = { genre: "", year: "", sort: "recent", rating: "" };
  }

  // --- FILTROS CATALOGO LOCALES ---

  function fetchCatalogItems(type, options = {}) {
    let items = state.enrichedItems.filter(item => item.media_type === type);

    if (state.filters.genre) items = items.filter(i => (i.genres || i.genre_ids || []).map(g => g.id || g).includes(Number(state.filters.genre)));
    if (state.filters.year) items = items.filter(i => yearOf(i) === String(state.filters.year));
    if (state.filters.rating) items = items.filter(i => Number(i.vote_average || 0) >= Number(state.filters.rating));

    // Ordenamiento local
    if (state.filters.sort === "popularity.desc") {
      items.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    } else if (state.filters.sort === "vote_average.desc") {
      items.sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0));
    } else { // recents
      items.reverse();
    }
    
    return items;
  }

  function renderCatalog(type, title, options = {}) {
    state.currentCatalog = { type, title, options };
    if (options.sort) state.filters.sort = options.sort;

    const items = fetchCatalogItems(type, options);
    const allMovies = state.enrichedItems.filter(i => i.media_type === "movie");
    const allTv = state.enrichedItems.filter(i => i.media_type === "tv");
    const titleHTML = titleWithGenre(title, type);

    app.innerHTML = catalogShellHTML(type, titleHTML, cardsHTML(items, type), sidebarHTML(type, state.filters.genre, allMovies, allTv));
    setCatalogControlValues();
    bindCatalogFilters(type, options);
    bindSidebar(type, allMovies, allTv);
    bindCards();
  }

  function renderSearch(query) {
    if (searchInput) searchInput.value = query;
    if (!query) return location.hash = "#/home";
    
    const term = query.toLowerCase();
    const items = state.enrichedItems.filter(item => titleOf(item).toLowerCase().includes(term));
    const allMovies = state.enrichedItems.filter(i => i.media_type === "movie");
    const allTv = state.enrichedItems.filter(i => i.media_type === "tv");

    app.innerHTML = catalogShellHTML("movie", `Resultados para <strong>${escapeHTML(query)}</strong>`, items.length ? cardsHTML(items) : emptyHTML("No encontré coincidencias en nuestra base de datos."), sidebarHTML("movie", "", allMovies, allTv));
    bindSidebar("movie", allMovies, allTv);
    bindCards();
  }

  function renderGenre(type, genreId) {
    if (type !== "movie" && type !== "tv") return location.hash = "#/home";
    state.filters.genre = genreId || "";
    state.filters.year = "";
    state.filters.rating = "";
    state.filters.sort = "popularity.desc";
    renderCatalog(type, type === "tv" ? "Series" : "Películas", {});
  }

  // --- COMPONENTES UI ---

  function catalogShellHTML(type, title, gridHTML, sidebar) {
    return `
      <section class="content-block container" style="padding-top:34px">
        <div class="layout-grid">
          <div>
            <div class="page-head"><h1 class="page-title">${title}</h1></div>
            ${catalogToolsHTML(type)}
            <div class="poster-grid">${gridHTML}</div>
          </div>
          ${sidebar}
        </div>
      </section>
    `;
  }

  function catalogToolsHTML(type) {
    return `
      <div class="catalog-tools">
        <label class="filter-pill-wrap">
          <select class="filter-pill" data-filter="genre" aria-label="Filtrar por género">
            <option value="">Todos los Géneros</option>
            ${state.genres[type].map((g) => `<option value="${g.id}">${escapeHTML(g.name)}</option>`).join("")}
          </select>
        </label>
        <label class="filter-pill-wrap">
          <select class="filter-pill" data-filter="year" aria-label="Filtrar por año">
            <option value="">Año</option>
            ${yearsHTML()}
          </select>
        </label>
        <label class="filter-pill-wrap">
          <select class="filter-pill" data-filter="sort" aria-label="Ordenar catálogo">
            <option value="recent">Más Recientes</option>
            <option value="popularity.desc">Populares</option>
            <option value="vote_average.desc">Calificación</option>
          </select>
        </label>
        <button class="reset-btn" type="button" id="resetFilters" aria-label="Limpiar filtros"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i></button>
      </div>
    `;
  }

  function heroHTML(item, index) {
    if (!item) return "";
    const type = item.media_type || "movie";
    const title = titleOf(item);
    const year = yearOf(item);
    const trailer = trailerKey(item);
    const bg = backdrop(item, "original");
    const desc = overviewOf(item);
    return `
      <section class="hero" data-hero-index="${index}">
        <div class="hero-bg" style="background-image:url('${bg}')"></div>
        <div class="container hero-content">
          <h1 class="hero-title">${escapeHTML(title)} <span class="pill-type">${type === "tv" ? "Serie" : "Película"}</span></h1>
          <div class="kicker-row">
            <span><i class="fa-solid fa-star" aria-hidden="true"></i> ${scoreText(item)}/10</span>
            <span class="tiny-dot"></span><span>${year}</span>
            <span class="tiny-dot"></span><span class="micro-badge source">${item.feedData?.quality || 'HD'}</span>
            <span class="tiny-dot"></span><span class="micro-badge lang">${item.feedData?.lang || 'Latino'}</span>
          </div>
          <p class="hero-desc">${escapeHTML(desc)}</p>
          <div class="cta-row">
            <a class="btn" href="#/${type}/${item.id}"><i class="fa-solid fa-play" aria-hidden="true"></i> Reproducir</a>
            ${trailer ? `<button class="btn ghost" data-trailer="${trailer}"><i class="fa-solid fa-video" aria-hidden="true"></i> Trailer</button>` : ""}
          </div>
        </div>
        <div class="hero-dots" aria-label="Carrusel principal">
          ${state.heroItems.map((_, dotIndex) => `<button class="hero-dot ${dotIndex === index ? "is-active" : ""}" data-hero-dot="${dotIndex}"></button>`).join("")}
        </div>
      </section>
    `;
  }

  function cardsHTML(items, forcedType) {
    if (!items || !items.length) return emptyHTML("No hay resultados para mostrar.");
    return items.map((item) => {
      const type = item.media_type || forcedType || "movie";
      const href = `#/${type}/${item.id}`;
      const title = titleOf(item);
      const year = yearOf(item);
      const rating = scoreText(item);
      const badgeClass = Number(item.vote_average || 0) >= 7 ? "ok" : Number(item.vote_average || 0) >= 5.8 ? "mid" : "";
      
      const qBadge = item.feedData?.quality ? `<span class="micro-badge source">${escapeHTML(item.feedData.quality)}</span>` : "";
      const langBadge = item.feedData?.lang ? `<span class="micro-badge lang">${escapeHTML(item.feedData.lang)}</span>` : "";

      return `
        <a class="movie-card" href="${href}" aria-label="Ver ${escapeHTML(title)}">
          <div class="poster-wrap">
            <img src="${poster(item, "w342")}" alt="${escapeHTML(title)}" loading="lazy" onerror="this.style.display='none'">
            <span class="card-shade"></span>
            <span class="card-topline">${qBadge}${year ? `<span class="micro-badge">${year}</span>` : ""}</span>
            <span class="rating-orb ${badgeClass}">${rating}</span>
            <span class="card-bottomline">${langBadge}</span>
          </div>
          <span class="card-title">${escapeHTML(title)}</span>
        </a>
      `;
    }).join("");
  }

  // --- REPRODUCTOR / FICHA ---

  function renderDetail(type, id) {
    if (!id) return location.hash = "#/home";
    const item = state.enrichedItems.find(i => String(i.id) === String(id) && i.media_type === type);
    
    if (!item) {
      return app.innerHTML = `<section class="content-block container"><div class="empty-state"><h1>No encontrado</h1><p>El título no está disponible en la base de datos local.</p></div></section>`;
    }

    const recommendations = state.enrichedItems
      .filter(i => i.media_type === type && i.id !== item.id)
      .sort(() => 0.5 - Math.random())
      .slice(0, 8);

    app.innerHTML = detailHTML(item, recommendations);
    bindTrailerButtons();
    bindShareButton(item);
    bindCards();
    bindPlayer(item.feedData);
  }

  function detailHTML(item, recommendations = []) {
    const type = item.media_type || "movie";
    const title = titleOf(item);
    const bg = backdrop(item, "original");
    const posterURL = poster(item, "w500");
    const year = yearOf(item);
    const runtime = runtimeOf(item);
    const percent = Math.round(Number(item.vote_average || 0) * 10);
    const director = directorOf(item, type);
    const cast = castOf(item);
    const lang = item.feedData?.lang || "Latino";
    const quality = item.feedData?.quality || "HD";
    const genreText = (item.genres || []).map((g) => g.name).join(" / ") || "Multigénero";
    
    return `
      <section class="detail-hero">
        <div class="detail-bg" style="background-image:url('${bg}')"></div>
        <div class="container detail-shell">
          <div class="detail-top">
            <aside class="detail-poster">
              <img src="${posterURL}" alt="${escapeHTML(title)}" onerror="this.style.display='none'">
            </aside>
            <article class="detail-main">
              <h1 class="detail-title">${escapeHTML(title)}</h1>
              <div class="big-rating-row">
                <div class="percent-ring" style="--p:${percent * 3.6}deg"><span>${percent}%</span></div>
                <div><div class="stars">${starsHTML(item.vote_average)}</div></div>
              </div>
              <div class="detail-meta">
                <span class="micro-badge source">${escapeHTML(quality)}</span>
                <span class="micro-badge lang">${escapeHTML(lang)}</span>
                ${year ? `<span>${year}</span>` : ""}
                ${runtime ? `<span>${runtime}</span>` : ""}
              </div>
              <p class="detail-desc">${escapeHTML(overviewOf(item))}</p>
              <div class="detail-info-list">
                <div><b>Género:</b> <span>${escapeHTML(genreText)}</span></div>
                <div><b>${type === "tv" ? "Creadores" : "Director"}:</b> <span>${escapeHTML(director)}</span></div>
                <div><b>Actores:</b> <span>${escapeHTML(cast)}</span></div>
              </div>
            </article>
            <aside class="info-side">
              <button class="btn share-btn" id="shareTitle"><i class="fa-solid fa-share-nodes"></i> Compartir</button>
            </aside>
          </div>

          <div class="watch-panel">
            <div id="playerControls" style="margin-bottom: 15px; padding:15px; background: rgba(0,0,0,0.3); border-radius:8px;">
               <h3 style="margin-bottom:12px; font-size:1.1rem;"><i class="fa-solid fa-play"></i> Reproductor Opciones</h3>
               ${type === 'movie' ? movieServersHTML(item.feedData) : tvSeasonsHTML(item.feedData)}
            </div>
            <div class="player-placeholder" style="aspect-ratio: 16/9; width: 100%; background: #000; border-radius: 8px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.5);">
               <iframe id="mainPlayer" src="" style="width:100%; height:100%; border:none;" allowfullscreen allow="autoplay; fullscreen"></iframe>
            </div>
          </div>

          ${recommendations.length ? `
            <section class="content-block" style="padding-bottom:0">
              <div class="page-head"><h2 class="page-title">Sugerencias</h2></div>
              <div class="poster-grid">${cardsHTML(recommendations, type)}</div>
            </section>` : ""}
        </div>
      </section>
    `;
  }

  function tvSeasonsHTML(feedData) {
    if (!feedData.episodes || !feedData.episodes.length) return "<p>No hay episodios disponibles aún.</p>";
    const seasons = [...new Set(feedData.episodes.map(e => e.season))].sort((a,b)=>a-b);
    return `
      <div style="display:flex; gap:12px; flex-wrap:wrap;">
        <select id="seasonSelect" style="padding:10px; background:#1e293b; color:white; border:1px solid #334155; border-radius:6px; font-weight:bold; cursor:pointer;">
            ${seasons.map(s => `<option value="${s}">Temporada ${s}</option>`).join('')}
        </select>
        <select id="episodeSelect" style="padding:10px; background:#1e293b; color:white; border:1px solid #334155; border-radius:6px; flex-grow:1; cursor:pointer;">
        </select>
      </div>
    `;
  }

  function movieServersHTML(feedData) {
    if (!feedData.servers || !feedData.servers.length) return "<p>Sin servidores disponibles.</p>";
    return `
      <div style="display:flex; gap:10px; flex-wrap:wrap;" id="serverContainer">
        ${feedData.servers.map((s, i) => `
            <button type="button" class="btn square server-btn" data-url="${s.url}" style="padding: 10px 15px; border:1px solid #334155; border-radius:6px; background:#1e293b; color:#fff; cursor:pointer; font-weight:500;">
                <i class="fa-solid fa-server"></i> ${escapeHTML(s.name)}
            </button>
        `).join('')}
      </div>
    `;
  }

  function bindPlayer(feedData) {
    const iframe = document.getElementById('mainPlayer');
    if (!iframe) return;

    if (feedData.type === 'movie' && feedData.servers?.length > 0) {
      const btns = document.querySelectorAll('.server-btn');
      
      const setActive = (btn) => {
        btns.forEach(b => { b.style.background = '#1e293b'; b.style.borderColor = '#334155'; });
        btn.style.background = '#e50914';
        btn.style.borderColor = '#e50914';
        iframe.src = btn.dataset.url;
      };
      
      setActive(btns[0]); // Seleccionar el primero por defecto
      
      btns.forEach(btn => {
        btn.addEventListener('click', () => setActive(btn));
      });
    }

    if (feedData.type === 'tv' && feedData.episodes?.length > 0) {
      const sSelect = document.getElementById('seasonSelect');
      const eSelect = document.getElementById('episodeSelect');
      
      const updateEps = () => {
        const season = parseInt(sSelect.value);
        const eps = feedData.episodes.filter(e => e.season === season).sort((a,b) => a.episode - b.episode);
        eSelect.innerHTML = eps.map(e => `<option value="${e.url}">${e.title || `Episodio ${e.episode}`}</option>`).join('');
        if (eps.length > 0) iframe.src = eps[0].url;
      };

      if (sSelect && eSelect) {
        sSelect.addEventListener('change', updateEps);
        eSelect.addEventListener('change', () => iframe.src = eSelect.value);
        updateEps();
      }
    }
  }


  // --- UTILS Y HELPERS COMPATIBLES ---

  function titleOf(item) {
    if (item.feedData?.title) return item.feedData.title;
    return item?.title || item?.name || item?.original_title || item?.original_name || "Sin título";
  }

  function overviewOf(item) {
    if (item.feedData?.["sipnosis manual"] && item.feedData["sipnosis manual"] !== "BLA BLABLA") return item.feedData["sipnosis manual"];
    return item?.overview || "Disfruta de esta entrega espectacular aquí mismo.";
  }

  function poster(item, size = "w342") {
    const manual = item.feedData?.["poster manual"];
    if (manual && manual !== "LINK" && manual.trim() !== "") return manual;
    if (!item?.poster_path) return fallbackImage();
    return `${IMG}/${size}${item.poster_path}`;
  }

  function backdrop(item, size = "w1280") {
    if (!item?.backdrop_path) return fallbackImage();
    return `${IMG}/${size}${item.backdrop_path}`;
  }

  function fallbackImage() {
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/axLJ9cAAAAASUVORK5CYII=";
  }

  function yearOf(item) {
    const date = item?.release_date || item?.first_air_date || item?.air_date;
    return date ? String(date).slice(0, 4) : "";
  }

  function scoreText(item) {
    const value = Number(item?.vote_average || 0);
    return value ? value.toFixed(1) : "N/A";
  }

  function runtimeOf(item) {
    if (item?.runtime) return `${item.runtime}m`;
    const episodeTime = Array.isArray(item?.episode_run_time) ? item.episode_run_time[0] : null;
    return episodeTime ? `${episodeTime}m` : "";
  }

  function trailerKey(item) {
    const videos = item?.videos?.results || [];
    const picked = videos.find((v) => v.site === "YouTube" && v.type === "Trailer");
    return picked?.key || "";
  }

  function starsHTML(vote) {
    const score = Math.max(0, Math.min(5, Math.round(Number(vote || 0) / 2)));
    return Array.from({ length: 5 }, (_, i) => `<i class="fa-solid fa-star ${i < score ? "is-active" : ""}"></i>`).join("");
  }

  function directorOf(item, type) {
    if (type === "tv") return (item.created_by || []).map((p) => p.name).join(", ");
    return (item.credits?.crew || []).filter(p => p.job === "Director").map(p => p.name).join(", ") || "No disponible";
  }

  function castOf(item) {
    return (item.credits?.cast || []).slice(0, 10).map((p) => p.name).join(", ") || "No disponible";
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#039;", '"': "&quot;" }[char]));
  }

  function notify(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => toast.classList.remove("show"), 2800);
  }

  function emptyHTML(text) { return `<div class="empty-state" style="grid-column:1/-1">${escapeHTML(text)}</div>`; }
  
  function folderIcon() { return `<i class="fa-solid fa-folder"></i>`; }

  function titleWithGenre(baseTitle, type) {
    const genre = state.genres[type].find((g) => String(g.id) === String(state.filters.genre));
    if (!genre) return escapeHTML(baseTitle);
    return `${escapeHTML(type === "tv" ? "Series por género:" : "Películas por género:")} <strong>${escapeHTML(genre.name)}</strong>`;
  }

  function yearsHTML() {
    const current = new Date().getFullYear() + 1;
    let html = "";
    for (let year = current; year >= 1980; year--) html += `<option value="${year}">${year}</option>`;
    return html;
  }

  // --- LÓGICA DE UI SECUNDARIA (SIDEBAR/FILTROS/ETC) ---

  function bindHomeFilters() {
    const genre = document.querySelector("#homeGenre");
    const year = document.querySelector("#homeYear");
    if (genre) genre.addEventListener("change", () => genre.value && (location.hash = `#/genre/movie/${genre.value}`));
    if (year) year.addEventListener("change", () => {
        if (!year.value) return;
        state.filters.year = year.value;
        location.hash = "#/peliculas";
    });
  }

  function homeFiltersHTML() {
    return `
      <section class="home-filters">
        <div class="container home-filter-grid">
          <div class="simple-filter">
            <label for="homeGenre">Buscar por Género:</label>
            <div class="select-line">
              <select id="homeGenre">
                <option value="">Seleccionar género</option>
                ${state.genres.movie.map((g) => `<option value="${g.id}">${escapeHTML(g.name)}</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="simple-filter">
            <label for="homeYear">Buscar por año:</label>
            <div class="select-line">
              <select id="homeYear">
                <option value="">Seleccionar año</option>
                ${yearsHTML()}
              </select>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function sidebarHTML(type, activeGenreId, allMovies, allTv) {
    const genres = state.genres[type] || [];
    const popular = state.popularSidebarType === "tv" ? allTv : allMovies;
    // Solo mostramos géneros que tengan algo de contenido
    const usedGenreIds = new Set((type === "tv" ? allTv : allMovies).flatMap(i => (i.genres || i.genre_ids || []).map(g => g.id || g)));
    
    return `
      <aside class="side-stack">
        <div class="side-card genres-side">
          <h2 class="side-title">Géneros</h2>
          <div class="genre-list">
            <a class="genre-chip ${!activeGenreId ? "is-active" : ""}" href="#/${type === "tv" ? "series" : "peliculas"}">${folderIcon()}Todo</a>
            ${genres.filter(g => usedGenreIds.has(g.id)).map((g) => `<a class="genre-chip ${String(g.id) === String(activeGenreId) ? "is-active" : ""}" href="#/genre/${type}/${g.id}">${folderIcon()}${escapeHTML(g.name)}</a>`).join("")}
          </div>
        </div>
        <div class="side-card">
          <h2 class="side-title">Disponibles</h2>
          <div class="popular-tabs">
            <button type="button" data-popular-tab="movie" class="${state.popularSidebarType === "movie" ? "is-active" : ""}">Películas</button>
            <button type="button" data-popular-tab="tv" class="${state.popularSidebarType === "tv" ? "is-active" : ""}">Series</button>
          </div>
          <div class="popular-list" id="popularList">
            ${popularItemsHTML(popular, state.popularSidebarType)}
          </div>
        </div>
      </aside>
    `;
  }

  function bindSidebar(currentType, popularMovie, popularTv) {
    document.querySelectorAll("[data-popular-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        state.popularSidebarType = button.dataset.popularTab;
        document.querySelectorAll("[data-popular-tab]").forEach((b) => b.classList.toggle("is-active", b === button));
        const list = document.querySelector("#popularList");
        if (list) list.innerHTML = popularItemsHTML(state.popularSidebarType === "tv" ? popularTv : popularMovie, state.popularSidebarType);
      });
    });
  }

  function popularItemsHTML(items, type) {
    return [...items].sort((a,b)=>(b.popularity||0)-(a.popularity||0)).slice(0, 5).map((item) => `
      <a class="popular-item" href="#/${type}/${item.id}">
        <img src="${poster(item, "w185")}" alt="${escapeHTML(titleOf(item))}" loading="lazy" onerror="this.style.display='none'">
        <span>
          <strong>${escapeHTML(titleOf(item))}</strong>
          <small>${yearOf(item)} · ${item.feedData?.quality || "HD"}</small>
          <span class="mini-score">${scoreText(item)}/10</span>
        </span>
      </a>
    `).join("") || emptyHTML("Sin contenido por ahora.");
  }

  function bindCatalogFilters(type, options = {}) {
    document.querySelectorAll("[data-filter]").forEach((select) => {
      select.addEventListener("change", () => {
        state.filters[select.dataset.filter] = select.value;
        renderCatalog(type, options.mode === "upcoming" ? "Próximos estrenos" : (type === "tv" ? "Series" : "Películas"), options);
      });
    });
    const reset = document.querySelector("#resetFilters");
    if (reset) reset.addEventListener("click", () => { setCatalogDefaults(); renderCatalog(type, type === "tv" ? "Series" : "Películas", options); });
  }

  function setCatalogControlValues() {
    document.querySelectorAll("[data-filter]").forEach(s => s.value = state.filters[s.dataset.filter] || "");
  }

  function bindCards() {
    document.querySelectorAll(".movie-card").forEach((card) => {
      card.addEventListener("mousemove", (e) => {
        const p = card.querySelector(".poster-wrap");
        if (!p || window.matchMedia("(max-width: 700px)").matches) return;
        const r = p.getBoundingClientRect();
        p.style.transform = `translateY(-5px) rotateX(${((e.clientY - r.top) / r.height - .5) * -3}deg) rotateY(${((e.clientX - r.left) / r.width - .5) * 4}deg)`;
      });
      card.addEventListener("mouseleave", () => {
        const p = card.querySelector(".poster-wrap");
        if (p) p.style.transform = "";
      });
    });
  }

  function bindHero() {
    clearTimeout(state.heroTimer);
    document.querySelectorAll("[data-hero-dot]").forEach(b => b.addEventListener("click", () => swapHero(Number(b.dataset.heroDot), true)));
    const h = document.querySelector(".hero");
    if (!h || state.heroItems.length <= 1) return;
    const pause = () => clearTimeout(state.heroTimer);
    const resume = () => { clearTimeout(state.heroTimer); state.heroTimer = setTimeout(() => swapHero((state.heroIndex + 1) % state.heroItems.length, false), 10000); };
    h.addEventListener("mouseenter", pause); h.addEventListener("mouseleave", resume);
    resume();
  }

  function swapHero(index, userAction = false) {
    if (!state.heroItems[index]) return;
    if (index === state.heroIndex && !userAction) {
        state.heroTimer = setTimeout(() => swapHero((state.heroIndex + 1) % state.heroItems.length, false), 10000);
        return;
    }
    clearTimeout(state.heroTimer);
    const oldHero = document.querySelector(".hero");
    if (!oldHero) return;
    state.heroIndex = index;
    oldHero.classList.add("is-fading");
    setTimeout(() => {
      const ch = document.querySelector(".hero");
      if (!ch) return;
      ch.outerHTML = heroHTML(state.heroItems[index], index);
      bindHero();
      bindTrailerButtons();
    }, 170);
  }

  function bindTrailerButtons() {
    document.querySelectorAll("[data-trailer]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        const key = button.dataset.trailer;
        if (!key) return notify("No hay trailer oficial disponible.");
        modalFrame.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${key}?autoplay=1" allowfullscreen></iframe>`;
        trailerModal.classList.add("is-open");
      });
    });
  }

  function closeTrailer() {
    if (trailerModal) trailerModal.classList.remove("is-open");
    if (modalFrame) modalFrame.innerHTML = "";
  }

  function bindShareButton(item) {
    const share = document.querySelector("#shareTitle");
    if (!share) return;
    share.addEventListener("click", async () => {
      try {
        if (navigator.share) await navigator.share({ title: titleOf(item), text: overviewOf(item), url: location.href });
        else { await navigator.clipboard.writeText(location.href); notify("Enlace copiado."); }
      } catch {}
    });
  }
})();