"use strict";
(function() {
  // ===== HELPER & ID CHECK =====
  var $ = function(id) { return document.getElementById(id); };
  var REQUIRED_IDS = [
    'ambientBackdrop','mainContainer','titlebar','ledPower','beatLed','ledStereo',
    'titlebarText','oledClock','oledDisplay','marqueeContainer','marquee',
    'oledInfo','titleDisplay','artistDisplay','yearDisplay','timeDisplay',
    'currentTime','totalTime','vizStage','spectrumCanvas','hudBadge',
    'vizControls','visStyleSelect','immersiveBtn','coverSection','coverContainer',
    'coverHalo','coverArt','searchSection','searchForm','artistInput','artistHint',
    'artistStatus','songInput','songHint','searchValidation','searchBtn',
    'resultsDrawer','activeTrackBar','activeTrackInfo','expandResultsBtn',
    'resultsBody','suggestions','playerDeck','audioPlayer','transportControls',
    'prevBtn','playBtn','pauseBtn','stopBtn','nextBtn','loopBtn','muteBtn',
    'sliderControls','volumeSlider','speedSlider','speedValue','directUrlGroup',
    'directUrl','directUrlBtn','lyricsSection','lyricsHeader','langBadge',
    'lyricsPanels','lyricsOriginal','lyricsTranslation','lyricsFallback',
    'googleTranslateLink','composerSection','composerInfo','compositionHistory',
    'm3uSection','m3uControls','m3uGenerate','m3uCopy','m3uDownload','m3uPreview',
    'statusBar','statusText','immersiveOverlay','immersiveCanvas','exitImmersive'
  ];
  REQUIRED_IDS.forEach(function(id) {
    if (!$(id)) console.warn('[WinGlass] Missing element: #' + id);
  });

  // ===== STATE =====
  var state = {
    verified: false,
    canonicalName: '',
    mbid: '',
    aliases: [],
    results: [],
    currentIndex: -1,
    isPlaying: false,
    isLooping: false,
    isMuted: false,
    volume: 0.95,
    speed: 1.0,
    visStyle: 'auto',
    fftLive: false,
    analyser: null,
    audioCtx: null,
    animFrame: null,
    beatHistory: [],
    beatAvg: 0,
    lastBeatTime: 0,
    refractoryMs: 180,
    lyricsCache: {},
    scrollPos: 0,
    resultsCollapsed: false
  };

  // ===== UTILITIES =====
  function norm(s) {
    if (!s) return '';
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function sanitize(s) {
    if (!s) return '';
    return s.normalize('NFC')
      .replace(/[-–—]/g, ' ')
      .replace(/[+\&\|!(){}\[\]\^"~\*\?:\/\\]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function isValidUrl(u) {
    try {
      var url = new URL(u);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch(e) { return false; }
  }

  function escapeAttr(s) {
    return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function setStatus(msg) {
    if ($('statusText')) $('statusText').textContent = msg;
  }

  function timeout(ms) {
    return new Promise(function(_, reject) {
      setTimeout(function() { reject(new Error('timeout')); }, ms);
    });
  }

  function withTimeout(promise, ms) {
    return Promise.race([promise, timeout(ms)]);
  }

  // ===== JSONP HELPER =====
  var jpCounter = 0;
  function jsonp(url, callbackParam, timeoutMs) {
    timeoutMs = timeoutMs || 8000;
    return new Promise(function(resolve, reject) {
      var cbName = '__jp_' + (++jpCounter) + '_' + Math.random().toString(36).substr(2, 6);
      var script = document.createElement('script');
      var timer = setTimeout(function() {
        cleanup();
        reject(new Error('JSONP timeout'));
      }, timeoutMs);

      function cleanup() {
        clearTimeout(timer);
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
      }

      window[cbName] = function(data) {
        cleanup();
        resolve(data);
      };

      script.onerror = function() {
        cleanup();
        reject(new Error('JSONP load error'));
      };

      var sep = url.indexOf('?') === -1 ? '?' : '&';
      script.src = url + sep + callbackParam + '=' + cbName;
      document.head.appendChild(script);
    });
  }

  function fetchJson(url, timeoutMs) {
    timeoutMs = timeoutMs || 8000;
    return withTimeout(fetch(url).then(function(r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }), timeoutMs);
  }

  // ===== SIMILARITY =====
  function bigrams(s) {
    var b = {};
    for (var i = 0; i < s.length - 1; i++) {
      var pair = s.substr(i, 2);
      b[pair] = (b[pair] || 0) + 1;
    }
    return b;
  }

  function diceCoefficient(a, b) {
    if (!a || !b) return 0;
    var ba = bigrams(a), bb = bigrams(b);
    var intersection = 0;
    var total = 0;
    var allKeys = {};
    Object.keys(ba).forEach(function(k) { allKeys[k] = true; });
    Object.keys(bb).forEach(function(k) { allKeys[k] = true; });
    Object.keys(allKeys).forEach(function(k) {
      total += (ba[k] || 0) + (bb[k] || 0);
      intersection += Math.min(ba[k] || 0, bb[k] || 0);
    });
    return total === 0 ? 0 : (2 * intersection) / total;
  }

  function levenshtein(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var matrix = [];
    for (var i = 0; i <= b.length; i++) matrix[i] = [i];
    for (var j = 0; j <= a.length; j++) matrix[0][j] = j;
    for (i = 1; i <= b.length; i++) {
      for (j = 1; j <= a.length; j++) {
        if (b.charAt(i-1) === a.charAt(j-1)) {
          matrix[i][j] = matrix[i-1][j-1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i-1][j-1] + 1,
            matrix[i][j-1] + 1,
            matrix[i-1][j] + 1
          );
        }
      }
    }
    return matrix[b.length][a.length];
  }

  function similarity(a, b) {
    var na = norm(a), nb = norm(b);
    if (na === nb) return 1;
    var d = diceCoefficient(na, nb);
    var maxLen = Math.max(na.length, nb.length);
    var lev = maxLen > 0 ? 1 - levenshtein(na, nb) / maxLen : 0;
    return (d + lev) / 2;
  }

  // ===== STOPWORDS =====
  var STOPWORDS = new Set([
    'a','o','de','da','do','the','of','la','el','e','y','and','um','uma',
    'que','para','por','com','sem','na','no','em','se','los','las','les',
    'des','du','le','un','une','il','di','del','das','dos','ao','aos'
  ]);

  function tokenize(s) {
    return norm(s).split(/\s+/).filter(function(t) { return t.length > 1 && !STOPWORDS.has(t); });
  }

  // ===== ANTI-SAMPLE FILTER =====
  function isSample(url, duration, title) {
    if (duration > 0 && duration < 45) return true;
    var patterns = /preview|sample|snippet|30s|clip|trailer/i;
    if (patterns.test(url)) return true;
    if (title && patterns.test(title)) return true;
    return false;
  }

  function isLegacyFormat(url) {
    return /\.(rma|rm|rmvb|rmv|ram|wma)(\?|$)/i.test(url);
  }

  function isPlayableFormat(url) {
    return /\.(mp3|mp4|m4a|flac|ogg|oga|opus|wav|aac|webm|mkv|avi|3gp)(\?|$)/i.test(url) || 
           !/\.\w{2,5}(\?|$)/i.test(url);
  }

  // ===== ARTIST VERIFICATION =====
  function verifyArtist(input) {
    var sanitized = sanitize(input);
    var normInput = norm(input);
    
    setStatus('Verificando artista...');
    
    var mbPromise = fetchJson(
      'https://musicbrainz.org/ws/2/artist/?query=artist:' + encodeURIComponent('"' + sanitized + '"') + '&limit=10&fmt=json',
      8000
    ).catch(function() { return null; });

    var itunesPromise = fetchJson(
      'https://itunes.apple.com/search?term=' + encodeURIComponent(sanitized) + '&entity=musicArtist&limit=10',
      8000
    ).catch(function() { return null; });

    var deezerPromise = jsonp(
      'https://api.deezer.com/search/artist?q=' + encodeURIComponent(sanitized) + '&limit=10&output=jsonp',
      'callback', 8000
    ).catch(function() { return null; });

    return Promise.allSettled([mbPromise, itunesPromise, deezerPromise]).then(function(results) {
      var mbData = results[0].status === 'fulfilled' ? results[0].value : null;
      var itunesData = results[1].status === 'fulfilled' ? results[1].value : null;
      var deezerData = results[2].status === 'fulfilled' ? results[2].value : null;

      if (!mbData && !itunesData && !deezerData) {
        return { verified: false, error: 'network', candidates: [] };
      }

      var candidates = [];

      // MusicBrainz candidates
      if (mbData && mbData.artists) {
        mbData.artists.forEach(function(a) {
          candidates.push({
            name: a.name,
            normName: norm(a.name),
            score: a.score || 0,
            mbid: a.id,
            aliases: (a.aliases || []).map(function(al) { return al.name; }),
            source: 'musicbrainz'
          });
        });
      }

      // iTunes candidates
      if (itunesData && itunesData.results) {
        itunesData.results.forEach(function(a) {
          candidates.push({
            name: a.artistName,
            normName: norm(a.artistName),
            score: 80,
            mbid: '',
            aliases: [],
            source: 'itunes'
          });
        });
      }

      // Deezer candidates
      if (deezerData && deezerData.data) {
        deezerData.data.forEach(function(a) {
          candidates.push({
            name: a.name,
            normName: norm(a.name),
            score: 75,
            mbid: '',
            aliases: [],
            source: 'deezer'
          });
        });
      }

      // Check for exact match (verified)
      var verified = null;
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if (c.normName === normInput) {
          if (c.score >= 90 || c.source !== 'musicbrainz') {
            // Confirm with second source
            var secondSource = candidates.find(function(c2) {
              return c2 !== c && norm(c2.name) === normInput;
            });
            if (c.score >= 90 || secondSource) {
              verified = c;
              break;
            }
          }
        }
        // Check aliases
        if (c.aliases) {
          for (var j = 0; j < c.aliases.length; j++) {
            if (norm(c.aliases[j]) === normInput && c.score >= 90) {
              verified = c;
              break;
            }
          }
        }
        if (verified) break;
      }

      if (verified) {
        return {
          verified: true,
          canonicalName: verified.name,
          mbid: verified.mbid || '',
          aliases: verified.aliases || [],
          candidates: candidates
        };
      }

      // Not verified - return suggestions
      var unique = [];
      var seen = {};
      candidates.forEach(function(c) {
        var n = norm(c.name);
        if (!seen[n] && similarity(c.name, input) >= 0.5) {
          seen[n] = true;
          unique.push(c);
        }
      });
      unique.sort(function(a, b) { return similarity(b.name, input) - similarity(a.name, input); });

      return {
        verified: false,
        error: null,
        candidates: unique.slice(0, 5)
      };
    });
  }

  // ===== SEARCH SOURCES =====
  function searchAudius(artist, song) {
    return fetchJson('https://discoveryprovider.audius.co/v1/full_tracks/search?query=' + 
      encodeURIComponent(artist + ' ' + song) + '&limit=15', 8000
    ).then(function(data) {
      if (!data || !data.data) return [];
      return data.data.filter(function(t) {
        return norm(t.user && t.user.name || '').includes(norm(artist)) ||
               norm(t.user && t.user.name || '') === norm(artist);
      }).map(function(t) {
        return {
          title: t.title || 'Unknown',
          artist: (t.user && t.user.name) || artist,
          url: t.track ? 'https://discoveryprovider.audius.co/v1/tracks/' + t.id + '/stream' : '',
          duration: t.duration || 0,
          cover: t.artwork ? (t.artwork['1000x1000'] || t.artwork['480x480'] || '') : '',
          year: t.release_date ? new Date(t.release_date).getFullYear() : 0,
          format: 'mp3',
          source: 'Audius'
        };
      }).filter(function(t) { return t.url && !isSample(t.url, t.duration, t.title); });
    }).catch(function() { return []; });
  }

  function searchArchive(artist, song) {
    var query = encodeURIComponent(artist + ' ' + song);
    return fetchJson(
      'https://archive.org/advancedsearch.php?q=' + query + 
      '+AND+mediatype:(audio+OR+movies)&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=date&fl[]=description&fl[]=duration&rows=20&output=json',
      8000
    ).then(function(data) {
      if (!data || !data.response || !data.response.docs) return [];
      return data.response.docs.filter(function(doc) {
        var creator = Array.isArray(doc.creator) ? doc.creator.join(' ') : (doc.creator || '');
        return norm(creator).includes(norm(artist));
      }).map(function(doc) {
        var id = doc.identifier;
        return {
          title: doc.title || id,
          artist: Array.isArray(doc.creator) ? doc.creator[0] : (doc.creator || artist),
          url: 'https://archive.org/download/' + id + '/',
          duration: parseFloat(doc.duration) || 0,
          cover: '',
          year: doc.date ? parseInt(doc.date.substr(0,4)) : 0,
          format: 'mp3',
          source: 'Archive.org',
          _id: id
        };
      }).filter(function(t) { return !isSample(t.url, t.duration, t.title); });
    }).catch(function() { return []; });
  }

  function searchMusicBrainzRecordings(mbid, song) {
    if (!mbid) return Promise.resolve([]);
    return fetchJson(
      'https://musicbrainz.org/ws/2/recording?query=artist:' + encodeURIComponent('"' + state.canonicalName + '"') +
      '+AND+' + encodeURIComponent('"' + sanitize(song) + '"') + '&limit=20&fmt=json&inc=releases',
      8000
    ).then(function(data) {
      if (!data || !data.recordings) return [];
      return data.recordings.map(function(r) {
        var year = 0;
        if (r.releases && r.releases.length > 0) {
          var d = r.releases[0].date;
          if (d) year = parseInt(d.substr(0,4));
        }
        if (r['first-release-date'] && r['first-release-date'].date) {
          var fy = parseInt(r['first-release-date'].date.substr(0,4));
          if (fy > 1900 && fy <= new Date().getFullYear()) year = fy;
        }
        return {
          title: r.title || '',
          artist: state.canonicalName,
          url: '',
          duration: (r.length || 0) / 1000,
          cover: '',
          year: year,
          format: '',
          source: 'MusicBrainz',
          mbid: r.id,
          _isMeta: true
        };
      });
    }).catch(function() { return []; });
  }

  function searchM3USources(artist, song) {
    // Search for M3U playlists mentioning the artist
    return fetchJson(
      'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(artist + ' m3u') +
      '+AND+mediatype:texts&fl[]=identifier&fl[]=title&rows=5&output=json',
      8000
    ).then(function(data) {
      if (!data || !data.response || !data.response.docs) return [];
      return data.response.docs.map(function(doc) {
        return {
          title: doc.title || doc.identifier,
          artist: artist,
          url: 'https://archive.org/download/' + doc.identifier + '/',
          duration: 0,
          cover: '',
          year: 0,
          format: 'm3u',
          source: 'Archive M3U',
          _isM3U: true,
          _id: doc.identifier
        };
      });
    }).catch(function() { return []; });
  }

  // ===== RELEVANCE SCORING =====
  function scoreResult(result, songInput, lyricText) {
    var tokens = tokenize(songInput);
    var normTitle = norm(result.title);
    var normSong = norm(songInput);
    var score = 0;
    var relevanceLabel = '';

    // Title matching
    if (normTitle === normSong) {
      score += 50;
      relevanceLabel = 'Título';
    } else if (tokens.length > 0 && tokens.every(function(t) { return normTitle.includes(t); })) {
      score += 35;
      relevanceLabel = 'Título';
    } else if (tokens.length > 0) {
      var matchCount = tokens.filter(function(t) { return normTitle.includes(t); }).length;
      if (matchCount / tokens.length >= 0.6) {
        score += 20;
        relevanceLabel = 'Título';
      }
    }

    // Lyric matching
    if (lyricText) {
      var normLyric = norm(lyricText);
      if (normLyric.includes(normSong) || normSong.length > 10 && normLyric.includes(normSong)) {
        score += 25;
        relevanceLabel = relevanceLabel ? 'Título+Letra' : 'Letra';
      } else if (tokens.length > 0) {
        var lyricMatch = tokens.filter(function(t) { return t.length > 3 && normLyric.includes(t); }).length;
        if (lyricMatch / tokens.length >= 0.6) {
          score += 25;
          relevanceLabel = relevanceLabel ? 'Título+Letra' : 'Letra';
        }
      }
    }

    // Format bonus
    if (result.url && isPlayableFormat(result.url)) score += 10;

    // Live/karaoke penalty
    if (/live|karaoke|instrumental|cover|tribute|remix/i.test(result.title) && 
        !/live|karaoke|instrumental|cover|tribute|remix/i.test(songInput)) {
      score -= 30;
    }

    return { score: Math.max(0, Math.min(100, score)), label: relevanceLabel };
  }

  // ===== LYRICS (LRCLIB) =====
  function fetchLyrics(artist, song) {
    var key = norm(artist) + '|' + norm(song);
    if (state.lyricsCache[key]) return Promise.resolve(state.lyricsCache[key]);
    
    return fetchJson(
      'https://lrclib.net/api/search?q=' + encodeURIComponent(song) + '&artist_name=' + encodeURIComponent(artist),
      8000
    ).then(function(data) {
      if (!data || !data.length) return null;
      var match = data.find(function(d) {
        return norm(d.artistName || '') === norm(artist) || 
               norm(d.trackName || '') === norm(song);
      }) || data[0];
      var lyrics = match.plainLyrics || match.syncedLyrics || '';
      if (lyrics) {
        state.lyricsCache[key] = { text: lyrics, lang: detectLanguage(lyrics) };
      }
      return state.lyricsCache[key];
    }).catch(function() { return null; });
  }

  // ===== LANGUAGE DETECTION =====
  function detectLanguage(text) {
    if (!text) return 'unknown';
    var ranges = {
      ja: /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]/,
      ko: /[\uac00-\ud7af\u1100-\u11ff]/,
      ru: /[\u0400-\u04ff]/,
      ar: /[\u0600-\u06ff]/,
      el: /[\u0370-\u03ff]/
    };
    for (var lang in ranges) {
      if (ranges[lang].test(text)) return lang;
    }
    // Check stopwords for latin-script languages
    var lower = text.toLowerCase();
    var ptWords = (lower.match(/\b(o|a|de|da|do|que|para|com|um|uma|na|no|se|e)\b/g) || []).length;
    var enWords = (lower.match(/\b(the|of|and|is|it|to|in|for|that|with|you)\b/g) || []).length;
    var esWords = (lower.match(/\b(el|la|de|que|los|del|las|un|por|con|una|es|en)\b/g) || []).length;
    var frWords = (lower.match(/\b(le|la|de|les|des|un|une|est|que|pour|dans|du|et|au)\b/g) || []).length;
    var max = Math.max(ptWords, enWords, esWords, frWords);
    if (max === 0) return 'unknown';
    if (ptWords === max) return 'pt';
    if (enWords === max) return 'en';
    if (esWords === max) return 'es';
    if (frWords === max) return 'fr';
    return 'unknown';
  }

  // ===== TRANSLATION (MyMemory) =====
  function translateToPtBr(text, sourceLang) {
    if (!text) return Promise.resolve('');
    var langPair = (sourceLang || 'en') + '|pt-BR';
    if (sourceLang === 'pt') langPair = 'pt-PT|pt-BR';
    
    // Chunk text into <=450 char segments on line breaks
    var lines = text.split('\n');
    var chunks = [];
    var current = '';
    lines.forEach(function(line) {
      if ((current + '\n' + line).length > 450 && current) {
        chunks.push(current);
        current = line;
      } else {
        current = current ? current + '\n' + line : line;
      }
    });
    if (current) chunks.push(current);

    return Promise.all(chunks.map(function(chunk, i) {
      return fetchJson(
        'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(chunk) + '&langpair=' + langPair,
        8000
      ).then(function(data) {
        if (data && data.responseData && data.responseData.translatedText) {
          return data.responseData.translatedText;
        }
        return chunk; // fallback: return original
      }).catch(function() { return chunk; });
    })).then(function(translated) {
      return translated.join('\n');
    });
  }

  // ===== COMPOSER / CREDITS =====
  function fetchComposerCredits(mbid) {
    if (!mbid) return Promise.resolve(null);
    return fetchJson(
      'https://musicbrainz.org/ws/2/recording/' + mbid + '?inc=work-rels+artist-rels&fmt=json',
      8000
    ).then(function(data) {
      if (!data) return null;
      var credits = { performers: [], composers: [], lyricists: [], arrangers: [] };
      
      if (data.relations) {
        data.relations.forEach(function(rel) {
          var target = rel.artist || (rel.work && rel.work);
          if (!target) return;
          var name = target.title || target.name || '';
          if (rel.type === 'performer' || rel['type-id'] && rel['type-id'].includes('performer')) {
            credits.performers.push(name);
          } else if (rel.type === 'composer' || rel.type === 'writer') {
            credits.composers.push(name);
          } else if (rel.type === 'lyricist') {
            credits.lyricists.push(name);
          } else if (rel.type === 'arranger') {
            credits.arrangers.push(name);
          }
          // Check work relations for composer/lyricist
          if (rel.work && rel.work.relations) {
            rel.work.relations.forEach(function(wr) {
              if (wr.type === 'composer' && wr.artist) credits.composers.push(wr.artist.name);
              if (wr.type === 'lyricist' && wr.artist) credits.lyricists.push(wr.artist.name);
            });
          }
        });
      }
      
      // Deduplicate
      ['performers','composers','lyricists','arrangers'].forEach(function(key) {
        credits[key] = credits[key].filter(function(v, i, a) { return v && a.indexOf(v) === i; });
      });
      
      return credits;
    }).catch(function() { return null; });
  }

  // ===== COVER ART CASCADE =====
  function fetchCover(artist, title, mbid) {
    var attempts = [];

    // Cover Art Archive (via MBID)
    if (mbid) {
      attempts.push(
        fetchJson('https://coverartarchive.org/release/' + mbid, 5000)
          .then(function(data) {
            if (data && data.images && data.images.length > 0) {
              return data.images[0].thumbnails['500'] || data.images[0].image;
            }
            throw new Error('no cover');
          }).catch(function() { return null; })
      );
    }

    // iTunes Artwork
    attempts.push(
      fetchJson('https://itunes.apple.com/search?term=' + encodeURIComponent(artist + ' ' + title) + 
        '&entity=song&limit=5', 5000
      ).then(function(data) {
        if (data && data.results && data.results.length > 0) {
          var art = data.results[0].artworkUrl100;
          return art ? art.replace('100x100', '600x600') : null;
        }
        return null;
      }).catch(function() { return null; })
    );

    // Deezer cover
    attempts.push(
      jsonp('https://api.deezer.com/search?q=' + encodeURIComponent(artist + ' ' + title) + 
        '&output=jsonp&limit=5', 'callback', 5000
      ).then(function(data) {
        if (data && data.data && data.data.length > 0 && data.data[0].album) {
          return data.data[0].album.cover_xl || data.data[0].album.cover_big || data.data[0].album.cover_medium;
        }
        return null;
      }).catch(function() { return null; })
    );

    return Promise.allSettled(attempts).then(function(results) {
      for (var i = 0; i < results.length; i++) {
        if (results[i].status === 'fulfilled' && results[i].value) {
          return results[i].value;
        }
      }
      return '';
    });
  }

  // ===== YEAR LOOKUP =====
  function fetchYear(artist, title, mbid) {
    if (!mbid) return Promise.resolve(0);
    return fetchJson(
      'https://musicbrainz.org/ws/2/recording/' + mbid + '?inc=releases&fmt=json&limit=5',
      5000
    ).then(function(data) {
      if (!data) return 0;
      var years = [];
      if (data['first-release-date'] && data['first-release-date'].date) {
        years.push(parseInt(data['first-release-date'].date.substr(0, 4)));
      }
      if (data.releases) {
        data.releases.forEach(function(r) {
          if (r.date) years.push(parseInt(r.date.substr(0, 4)));
        });
      }
      var currentYear = new Date().getFullYear();
      years = years.filter(function(y) { return y >= 1900 && y <= currentYear; });
      return years.length > 0 ? Math.min.apply(null, years) : 0;
    }).catch(function() { return 0; });
  }

  // ===== AUDIO ENGINE (ANTI-MUTE) =====
  var audio = null;

  function initAudio() {
    audio = $('audioPlayer');
    if (!audio) return;
    
    // CRITICAL: Anti-mute rule
    audio.defaultMuted = false;
    audio.muted = false;
    audio.volume = state.volume;
    
    // Events
    audio.addEventListener('play', function() {
      // Re-assert anti-mute on every play
      audio.defaultMuted = false;
      audio.muted = false;
      audio.volume = state.volume;
      state.isPlaying = true;
      initAnalysis();
    });
    
    audio.addEventListener('pause', function() { state.isPlaying = false; });
    audio.addEventListener('ended', function() {
      state.isPlaying = false;
      if (state.isLooping) { audio.currentTime = 0; audio.play().catch(function(){}); }
      else if (state.currentIndex < state.results.length - 1) { playNext(); }
    });
    
    audio.addEventListener('timeupdate', function() {
      $('currentTime').textContent = formatTime(audio.currentTime);
    });
    
    audio.addEventListener('loadedmetadata', function() {
      $('totalTime').textContent = formatTime(audio.duration);
      // Anti-sample check on loaded metadata
      if (audio.duration > 0 && audio.duration < 45) {
        setStatus('⚠ Faixa muito curta (< 45s) — possível preview.');
      }
    });
    
    audio.addEventListener('error', function() {
      setStatus('Erro ao carregar áudio. Tente outra fonte.');
    });
  }

  // ===== AUDIO ANALYSIS (captureStream -> AnalyserNode ONLY) =====
  function initAnalysis() {
    if (state.analyser) return;
    try {
      var stream = null;
      if (audio.captureStream) {
        stream = audio.captureStream();
      } else if (audio.mozCaptureStream) {
        stream = audio.mozCaptureStream();
      }
      if (!stream) {
        state.fftLive = false;
        $('hudBadge').textContent = 'Sync Melódico';
        return;
      }
      
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      var source = state.audioCtx.createMediaStreamSource(stream);
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 2048;
      state.analyser.smoothingTimeConstant = 0.8;
      // ONLY connect to analyser, NEVER to destination
      source.connect(state.analyser);
      state.fftLive = true;
      $('hudBadge').textContent = 'FFT Ao Vivo';
      
      // Verify data is not all zeros after 2s
      setTimeout(function() {
        if (state.analyser) {
          var arr = new Uint8Array(state.analyser.frequencyBinCount);
          state.analyser.getByteFrequencyData(arr);
          var sum = 0;
          for (var i = 0; i < arr.length; i++) sum += arr[i];
          if (sum === 0) {
            state.fftLive = false;
            $('hudBadge').textContent = 'Sync Melódico';
          }
        }
      }, 2000);
    } catch(e) {
      state.fftLive = false;
      $('hudBadge').textContent = 'Sync Melódico';
    }
  }

  // ===== VISUALIZER ENGINE =====
  var vizCanvas, vizCtx, vizWidth, vizHeight;
  var particles = [];
  var shockwaves = [];

  function initVisualizer() {
    vizCanvas = $('spectrumCanvas');
    if (!vizCanvas) return;
    vizCtx = vizCanvas.getContext('2d');
    resizeVizCanvas();
    
    var ro = new ResizeObserver(function() { resizeVizCanvas(); });
    ro.observe(vizCanvas.parentElement);
    
    startVizLoop();
  }

  function resizeVizCanvas() {
    if (!vizCanvas) return;
    var dpr = window.devicePixelRatio || 1;
    var rect = vizCanvas.parentElement.getBoundingClientRect();
    vizWidth = rect.width;
    vizHeight = rect.height;
    vizCanvas.width = vizWidth * dpr;
    vizCanvas.height = vizHeight * dpr;
    vizCanvas.style.width = vizWidth + 'px';
    vizCanvas.style.height = vizHeight + 'px';
    if (vizCtx) vizCtx.scale(dpr, dpr);
  }

  function startVizLoop() {
    function loop() {
      state.animFrame = requestAnimationFrame(loop);
      if (document.hidden) return;
      drawVisualizer();
    }
    state.animFrame = requestAnimationFrame(loop);
  }

  function getFrequencyData() {
    if (!state.analyser || !state.fftLive) return null;
    var data = new Uint8Array(state.analyser.frequencyBinCount);
    state.analyser.getByteFrequencyData(data);
    return data;
  }

  function getTimeDomainData() {
    if (!state.analyser || !state.fftLive) return null;
    var data = new Uint8Array(state.analyser.frequencyBinCount);
    state.analyser.getByteTimeDomainData(data);
    return data;
  }

  // Beat detection
  function detectBeat(freqData) {
    if (!freqData) return false;
    // Low bins (bass)
    var bassEnergy = 0;
    var bassBins = Math.min(10, freqData.length);
    for (var i = 0; i < bassBins; i++) bassEnergy += freqData[i];
    bassEnergy /= bassBins;
    
    state.beatHistory.push(bassEnergy);
    if (state.beatHistory.length > 30) state.beatHistory.shift();
    
    var avg = state.beatHistory.reduce(function(a,b) { return a+b; }, 0) / state.beatHistory.length;
    state.beatAvg = avg;
    
    var now = performance.now();
    if (bassEnergy > avg * 1.4 && bassEnergy > 80 && (now - state.lastBeatTime) > state.refractoryMs) {
      state.lastBeatTime = now;
      return true;
    }
    return false;
  }

  function getSpectralCentroid(freqData) {
    if (!freqData) return 0;
    var weightedSum = 0, totalEnergy = 0;
    for (var i = 0; i < freqData.length; i++) {
      weightedSum += i * freqData[i];
      totalEnergy += freqData[i];
    }
    return totalEnergy > 0 ? weightedSum / totalEnergy : 0;
  }

  function getHighFreqEnergy(freqData) {
    if (!freqData) return 0;
    var sum = 0;
    var start = Math.floor(freqData.length * 0.7);
    for (var i = start; i < freqData.length; i++) sum += freqData[i];
    return sum / (freqData.length - start);
  }

  function drawVisualizer() {
    if (!vizCtx || !vizWidth) return;
    vizCtx.clearRect(0, 0, vizWidth, vizHeight);
    
    var freqData = getFrequencyData();
    var timeData = getTimeDomainData();
    var isBeat = detectBeat(freqData);
    
    // Update beat LED
    var beatLed = $('beatLed');
    if (isBeat) {
      beatLed.classList.add('beat-active');
      setTimeout(function() { beatLed.classList.remove('beat-active'); }, 100);
      // Cover halo pulse
      document.documentElement.style.setProperty('--beat-scale', '1.08');
      document.documentElement.style.setProperty('--beat-glow', '12');
      setTimeout(function() {
        document.documentElement.style.setProperty('--beat-scale', '1');
        document.documentElement.style.setProperty('--beat-glow', '0');
      }, 150);
      // Shockwave
      shockwaves.push({ x: vizWidth/2, y: vizHeight/2, r: 10, maxR: vizWidth * 0.4, alpha: 0.5 });
    }
    
    var centroid = getSpectralCentroid(freqData);
    var highEnergy = getHighFreqEnergy(freqData);
    var style = state.visStyle;
    
    // Genre auto selection
    if (style === 'auto') {
      if (centroid < 30) style = '2'; // Bass heavy -> reactor
      else if (centroid < 80) style = '3'; // Mid -> Aurora
      else style = '0'; // High -> LED bars
    }
    
    // Synthetic fallback data
    if (!freqData && state.isPlaying) {
      freqData = generateSyntheticData();
    }
    
    switch(String(style)) {
      case '0': drawLEDBars(freqData); break;
      case '1': drawDualGlow(freqData); break;
      case '2': drawBassReactor(freqData, isBeat); break;
      case '3': drawAurora(freqData, centroid); break;
      case '4': drawCyberGrid(freqData, timeData); break;
      case '5': drawCRTScope(timeData); break;
      default: drawLEDBars(freqData);
    }
    
    // Update shockwaves
    shockwaves = shockwaves.filter(function(s) {
      s.r += 3;
      s.alpha -= 0.02;
      if (s.alpha <= 0 || s.r >= s.maxR) return false;
      vizCtx.beginPath();
      vizCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      vizCtx.strokeStyle = 'rgba(0, 212, 255, ' + s.alpha + ')';
      vizCtx.lineWidth = 2;
      vizCtx.stroke();
      return true;
    });

    // Particles for high freq
    if (highEnergy > 60) {
      for (var p = 0; p < 2; p++) {
        particles.push({
          x: Math.random() * vizWidth,
          y: vizHeight,
          vx: (Math.random() - 0.5) * 2,
          vy: -Math.random() * 3 - 1,
          life: 1,
          size: Math.random() * 3 + 1
        });
      }
    }
    
    particles = particles.filter(function(p) {
      p.x += p.vx;
      p.y += p.vy;
      p.life -= 0.02;
      if (p.life <= 0) return false;
      vizCtx.beginPath();
      vizCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      vizCtx.fillStyle = 'rgba(0, 212, 255, ' + p.life + ')';
      vizCtx.fill();
      return true;
    });
  }

  function generateSyntheticData() {
    var data = new Uint8Array(512);
    var t = audio ? audio.currentTime : 0;
    var bpm = 120;
    var beatPhase = (t * bpm / 60) % 1;
    for (var i = 0; i < data.length; i++) {
      var freq = i / data.length;
      var bass = Math.max(0, Math.sin(beatPhase * Math.PI * 2) * 200 * (1 - freq));
      var mid = Math.sin(t * 3 + i * 0.1) * 80 * Math.exp(-Math.abs(freq - 0.3) * 5);
      var high = Math.sin(t * 7 + i * 0.3) * 40 * freq;
      data[i] = Math.max(0, Math.min(255, bass + mid + high + Math.random() * 20));
    }
    return data;
  }

  // Style 0: Winamp LED Bars
  function drawLEDBars(freqData) {
    if (!freqData) return;
    var bars = 48;
    var barW = (vizWidth - bars) / bars;
    var peakHold = new Array(bars).fill(0);
    
    for (var i = 0; i < bars; i++) {
      var idx = Math.floor(i * freqData.length / bars / 2);
      var val = freqData[idx] || 0;
      var h = (val / 255) * vizHeight * 0.85;
      var x = i * (barW + 1);
      var y = vizHeight - h;
      
      // LED segments
      var segments = 20;
      var segH = h / segments;
      for (var s = 0; s < segments; s++) {
        var sy = vizHeight - (s + 1) * segH;
        var ratio = s / segments;
        var r, g, b;
        if (ratio < 0.6) { r = 0; g = 255; b = 100; }
        else if (ratio < 0.8) { r = 255; g = 200; b = 0; }
        else { r = 255; g = 50; b = 50; }
        vizCtx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',0.9)';
        vizCtx.fillRect(x, sy, barW, segH - 1);
      }
      
      // Floor reflection
      vizCtx.fillStyle = 'rgba(0, 255, 100, 0.1)';
      vizCtx.fillRect(x, vizHeight - 2, barW, 2);
      
      // Peak hold
      if (val > peakHold[i]) peakHold[i] = val;
      else peakHold[i] -= 3;
      if (peakHold[i] > 0) {
        var peakY = vizHeight - (peakHold[i] / 255) * vizHeight * 0.85;
        vizCtx.fillStyle = '#fff';
        vizCtx.fillRect(x, peakY, barW, 2);
      }
    }
  }

  // Style 1: Dual Symmetrical Glow
  function drawDualGlow(freqData) {
    if (!freqData) return;
    vizCtx.globalCompositeOperation = 'lighter';
    var half = vizWidth / 2;
    var bars = 64;
    
    for (var i = 0; i < bars; i++) {
      var idx = Math.floor(i * freqData.length / bars / 2);
      var val = freqData[idx] || 0;
      var h = (val / 255) * vizHeight * 0.8;
      var barW = half / bars;
      
      // Left side
      var gradient1 = vizCtx.createLinearGradient(0, vizHeight, 0, vizHeight - h);
      gradient1.addColorStop(0, 'rgba(0, 100, 255, 0.8)');
      gradient1.addColorStop(1, 'rgba(0, 212, 255, 0.2)');
      vizCtx.fillStyle = gradient1;
      vizCtx.fillRect(half - (i + 1) * barW, vizHeight - h, barW - 1, h);
      
      // Right side (mirror)
      var gradient2 = vizCtx.createLinearGradient(0, vizHeight, 0, vizHeight - h);
      gradient2.addColorStop(0, 'rgba(255, 50, 100, 0.8)');
      gradient2.addColorStop(1, 'rgba(255, 100, 200, 0.2)');
      vizCtx.fillStyle = gradient2;
      vizCtx.fillRect(half + i * barW, vizHeight - h, barW - 1, h);
    }
    vizCtx.globalCompositeOperation = 'source-over';
  }

  // Style 2: Circular Bass Reactor
  function drawBassReactor(freqData, isBeat) {
    if (!freqData) return;
    var cx = vizWidth / 2;
    var cy = vizHeight / 2;
    var radius = Math.min(vizWidth, vizHeight) * 0.25;
    var bars = 90;
    var t = audio ? audio.currentTime : 0;
    
    // Rotating vinyl
    vizCtx.save();
    vizCtx.translate(cx, cy);
    vizCtx.rotate(t * 0.5);
    
    // Vinyl grooves
    for (var r = radius * 0.3; r < radius; r += 4) {
      vizCtx.beginPath();
      vizCtx.arc(0, 0, r, 0, Math.PI * 2);
      vizCtx.strokeStyle = 'rgba(40, 40, 60, 0.5)';
      vizCtx.lineWidth = 1;
      vizCtx.stroke();
    }
    
    // Center label
    vizCtx.beginPath();
    vizCtx.arc(0, 0, radius * 0.25, 0, Math.PI * 2);
    vizCtx.fillStyle = 'rgba(0, 212, 255, 0.2)';
    vizCtx.fill();
    vizCtx.strokeStyle = 'rgba(0, 212, 255, 0.5)';
    vizCtx.lineWidth = 2;
    vizCtx.stroke();
    
    vizCtx.restore();
    
    // Frequency bars around circle
    for (var i = 0; i < bars; i++) {
      var idx = Math.floor(i * freqData.length / bars / 2);
      var val = freqData[idx] || 0;
      var angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
      var barLen = (val / 255) * radius * 0.8;
      
      var x1 = cx + Math.cos(angle) * radius;
      var y1 = cy + Math.sin(angle) * radius;
      var x2 = cx + Math.cos(angle) * (radius + barLen);
      var y2 = cy + Math.sin(angle) * (radius + barLen);
      
      vizCtx.beginPath();
      vizCtx.moveTo(x1, y1);
      vizCtx.lineTo(x2, y2);
      var hue = (i / bars) * 360;
      vizCtx.strokeStyle = 'hsla(' + hue + ', 80%, 60%, 0.8)';
      vizCtx.lineWidth = 2;
      vizCtx.stroke();
    }
  }

  // Style 3: Melodic Aurora Ribbons
  function drawAurora(freqData, centroid) {
    if (!freqData) return;
    var t = audio ? audio.currentTime : 0;
    var ribbons = 5;
    
    for (var r = 0; r < ribbons; r++) {
      vizCtx.beginPath();
      var yBase = vizHeight * (0.3 + r * 0.12);
      var elevation = centroid / 256 * 30;
      
      for (var x = 0; x < vizWidth; x += 3) {
        var freqIdx = Math.floor(x / vizWidth * freqData.length / 2);
        var val = freqData[freqIdx] || 0;
        var y = yBase - elevation + 
                Math.sin(x * 0.01 + t * (1 + r * 0.3)) * (val / 255) * 40 +
                Math.sin(x * 0.02 + t * 2) * 10;
        if (x === 0) vizCtx.moveTo(x, y);
        else vizCtx.lineTo(x, y);
      }
      
      var hue = 120 + r * 40 + centroid * 0.5;
      vizCtx.strokeStyle = 'hsla(' + hue + ', 70%, 50%, 0.6)';
      vizCtx.lineWidth = 3;
      vizCtx.shadowColor = 'hsla(' + hue + ', 70%, 50%, 0.3)';
      vizCtx.shadowBlur = 10;
      vizCtx.stroke();
      vizCtx.shadowBlur = 0;
    }
  }

  // Style 4: 3D Cyber Grid
  function drawCyberGrid(freqData, timeData) {
    var t = audio ? audio.currentTime : 0;
    var cols = 20, rows = 12;
    var cellW = vizWidth / cols;
    var cellH = vizHeight / rows;
    
    // Grid lines with perspective
    vizCtx.strokeStyle = 'rgba(0, 212, 255, 0.15)';
    vizCtx.lineWidth = 1;
    
    for (var r = 0; r <= rows; r++) {
      var y = r * cellH;
      var perspective = 1 - (r / rows) * 0.5;
      vizCtx.beginPath();
      vizCtx.moveTo(vizWidth * (0.5 - 0.5 * perspective), y);
      vizCtx.lineTo(vizWidth * (0.5 + 0.5 * perspective), y);
      vizCtx.stroke();
    }
    
    for (var c = 0; c <= cols; c++) {
      vizCtx.beginPath();
      var topX = vizWidth * 0.5 + (c - cols/2) * cellW * 0.5;
      var botX = c * cellW;
      vizCtx.moveTo(topX, 0);
      vizCtx.lineTo(botX, vizHeight);
      vizCtx.stroke();
    }
    
    // Energy waves
    if (freqData) {
      for (var i = 0; i < 3; i++) {
        var waveY = vizHeight * (0.3 + i * 0.2);
        vizCtx.beginPath();
        for (var x = 0; x < vizWidth; x += 2) {
          var idx = Math.floor(x / vizWidth * freqData.length / 3);
          var val = (freqData[idx] || 0) / 255;
          var y = waveY + Math.sin(x * 0.02 + t * 3 + i) * val * 30;
          if (x === 0) vizCtx.moveTo(x, y);
          else vizCtx.lineTo(x, y);
        }
        vizCtx.strokeStyle = 'rgba(0, 212, 255, ' + (0.5 - i * 0.15) + ')';
        vizCtx.lineWidth = 2;
        vizCtx.stroke();
      }
    }
    
    // Tunnel effect
    var tunnelR = 50 + Math.sin(t) * 20;
    for (var ring = 0; ring < 5; ring++) {
      var rr = tunnelR + ring * 30;
      vizCtx.beginPath();
      vizCtx.ellipse(vizWidth/2, vizHeight/2, rr, rr * 0.5, 0, 0, Math.PI * 2);
      vizCtx.strokeStyle = 'rgba(0, 212, 255, ' + (0.3 - ring * 0.05) + ')';
      vizCtx.lineWidth = 1;
      vizCtx.stroke();
    }
  }

  // Style 5: CRT Oscilloscope
  function drawCRTScope(timeData) {
    if (!timeData) {
      // Draw idle line
      vizCtx.beginPath();
      vizCtx.moveTo(0, vizHeight / 2);
      vizCtx.lineTo(vizWidth, vizHeight / 2);
      vizCtx.strokeStyle = 'rgba(0, 255, 100, 0.3)';
      vizCtx.lineWidth = 1;
      vizCtx.stroke();
      return;
    }
    
    // CRT glow background
    vizCtx.fillStyle = 'rgba(0, 20, 10, 0.3)';
    vizCtx.fillRect(0, 0, vizWidth, vizHeight);
    
    // Grid
    vizCtx.strokeStyle = 'rgba(0, 255, 100, 0.05)';
    vizCtx.lineWidth = 1;
    for (var g = 0; g < vizWidth; g += 40) {
      vizCtx.beginPath(); vizCtx.moveTo(g, 0); vizCtx.lineTo(g, vizHeight); vizCtx.stroke();
    }
    for (g = 0; g < vizHeight; g += 30) {
      vizCtx.beginPath(); vizCtx.moveTo(0, g); vizCtx.lineTo(vizWidth, g); vizCtx.stroke();
    }
    
    // Waveform
    vizCtx.beginPath();
    var sliceW = vizWidth / timeData.length;
    for (var i = 0; i < timeData.length; i++) {
      var v = timeData[i] / 128.0;
      var y = (v * vizHeight) / 2;
      if (i === 0) vizCtx.moveTo(0, y);
      else vizCtx.lineTo(i * sliceW, y);
    }
    vizCtx.strokeStyle = '#00ff88';
    vizCtx.lineWidth = 2;
    vizCtx.shadowColor = '#00ff88';
    vizCtx.shadowBlur = 8;
    vizCtx.stroke();
    vizCtx.shadowBlur = 0;
    
    // Scanline effect
    vizCtx.fillStyle = 'rgba(0, 0, 0, 0.03)';
    for (var sl = 0; sl < vizHeight; sl += 3) {
      vizCtx.fillRect(0, sl, vizWidth, 1);
    }
  }

  // ===== IMMERSIVE MODE =====
  function enterImmersive() {
    $('immersiveOverlay').hidden = false;
    var canvas = $('immersiveCanvas');
    var dpr = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    canvas.style.width = window.innerWidth + 'px';
    canvas.style.height = window.innerHeight + 'px';
    
    // Swap viz to immersive canvas
    var origCanvas = vizCanvas;
    var origCtx = vizCtx;
    var origW = vizWidth;
    var origH = vizHeight;
    
    vizCanvas = canvas;
    vizCtx = canvas.getContext('2d');
    vizCtx.scale(dpr, dpr);
    vizWidth = window.innerWidth;
    vizHeight = window.innerHeight;
    
    $('exitImmersive').onclick = function() {
      exitImmersive();
    };
    
    function exitImmersive() {
      $('immersiveOverlay').hidden = true;
      vizCanvas = origCanvas;
      vizCtx = origCtx;
      vizWidth = origW;
      vizHeight = origH;
      resizeVizCanvas();
    }
  }

  // ===== SEARCH EXECUTION =====
  function executeSearch() {
    var artistInput = $('artistInput').value.trim();
    var songInput = $('songInput').value.trim();
    
    // Validation
    if (!artistInput) {
      $('searchValidation').textContent = '⚠ Preencha o nome do artista.';
      return;
    }
    if (!songInput || songInput.length < 2) {
      $('searchValidation').textContent = '⚠ Informe pelo menos 2 caracteres para a música.';
      return;
    }
    $('searchValidation').textContent = '';
    
    // Show loading
    $('resultsBody').textContent = '';
    var loadingEl = document.createElement('div');
    loadingEl.className = 'placeholder-text';
    loadingEl.textContent = 'Verificando artista...';
    $('resultsBody').appendChild(loadingEl);
    
    setStatus('Verificando artista "' + artistInput + '"...');
    
    // Step 1: Verify artist
    verifyArtist(artistInput).then(function(result) {
      if (result.error === 'network') {
        $('resultsBody').textContent = '';
        var msg = document.createElement('p');
        msg.className = 'placeholder-text';
        msg.textContent = 'Não foi possível verificar o artista agora (sem conexão com as bases de dados). Tente novamente.';
        $('resultsBody').appendChild(msg);
        $('artistStatus').textContent = '✕ Erro de conexão';
        $('artistStatus').className = 'artist-status error';
        setStatus('Erro de conexão ao verificar artista.');
        return;
      }
      
      if (!result.verified) {
        state.verified = false;
        $('artistStatus').textContent = '';
        $('artistStatus').className = 'artist-status';
        
        // Show suggestions
        $('resultsBody').textContent = '';
        var msg = document.createElement('p');
        msg.className = 'placeholder-text';
        msg.textContent = "Artista '" + artistInput + "' não encontrado com esse nome exato. Você quis dizer:";
        $('resultsBody').appendChild(msg);
        
        if (result.candidates && result.candidates.length > 0) {
          $('suggestions').hidden = false;
          $('suggestions').textContent = '';
          result.candidates.forEach(function(c) {
            var btn = document.createElement('button');
            btn.className = 'suggestion-btn';
            btn.textContent = c.name;
            btn.addEventListener('click', function() {
              $('artistInput').value = c.name;
              $('suggestions').hidden = true;
              executeSearch();
            });
            $('suggestions').appendChild(btn);
          });
        } else {
          $('suggestions').hidden = true;
          var noSug = document.createElement('p');
          noSug.className = 'placeholder-text';
          noSug.textContent = 'Nenhuma sugestão encontrada. Verifique a grafia e tente novamente.';
          $('resultsBody').appendChild(noSug);
        }
        setStatus('Artista não verificado. Use uma sugestão ou corrija o nome.');
        return;
      }
      
      // VERIFIED
      state.verified = true;
      state.canonicalName = result.canonicalName;
      state.mbid = result.mbid || '';
      state.aliases = result.aliases || [];
      
      $('artistStatus').textContent = '✔ Artista verificado: ' + result.canonicalName;
      $('artistStatus').className = 'artist-status verified';
      $('suggestions').hidden = true;
      
      setStatus('Artista verificado. Buscando faixas...');
      
      // Step 2: Search for tracks
      return searchTracks(result.canonicalName, songInput, result.mbid);
    }).catch(function(err) {
      $('resultsBody').textContent = '';
      var msg = document.createElement('p');
      msg.className = 'placeholder-text';
      msg.textContent = 'Erro inesperado: ' + (err.message || 'tente novamente.');
      $('resultsBody').appendChild(msg);
      setStatus('Erro na busca.');
    });
  }

  function searchTracks(canonicalName, songInput, mbid) {
    $('resultsBody').textContent = '';
    var loadingEl = document.createElement('div');
    loadingEl.className = 'placeholder-text';
    loadingEl.innerHTML = '';
    loadingEl.textContent = 'Buscando faixas de ' + canonicalName + '...';
    $('resultsBody').appendChild(loadingEl);
    
    // Parallel search
    var audiusP = searchAudius(canonicalName, songInput);
    var archiveP = searchArchive(canonicalName, songInput);
    var mbRecordingsP = searchMusicBrainzRecordings(mbid, songInput);
    var m3uP = searchM3USources(canonicalName, songInput);
    var lyricsP = fetchLyrics(canonicalName, songInput);
    
    Promise.allSettled([audiusP, archiveP, mbRecordingsP, m3uP, lyricsP]).then(function(results) {
      var audiusResults = results[0].status === 'fulfilled' ? results[0].value : [];
      var archiveResults = results[1].status === 'fulfilled' ? results[1].value : [];
      var mbResults = results[2].status === 'fulfilled' ? results[2].value : [];
      var m3uResults = results[3].status === 'fulfilled' ? results[3].value : [];
      var lyricsData = results[4].status === 'fulfilled' ? results[4].value : null;
      
      // Combine and filter
      var allResults = [];
      
      // Artist filter (4.3)
      function passesArtistFilter(r) {
        var rArtist = norm(r.artist || '');
        var cNorm = norm(canonicalName);
        if (rArtist === cNorm) return true;
        if (state.aliases.some(function(a) { return norm(a) === rArtist; })) return true;
        return false;
      }
      
      audiusResults.filter(passesArtistFilter).forEach(function(r) { allResults.push(r); });
      archiveResults.filter(passesArtistFilter).forEach(function(r) { allResults.push(r); });
      m3uResults.filter(passesArtistFilter).forEach(function(r) { allResults.push(r); });
      
      // Score results (4.4)
      var lyricText = lyricsData ? lyricsData.text : '';
      var scored = allResults.map(function(r) {
        var s = scoreResult(r, songInput, lyricText);
        return Object.assign({}, r, { score: s.score, relevanceLabel: s.label });
      }).filter(function(r) { return r.score >= 40; });
      
      // Sort by score
      scored.sort(function(a, b) { return b.score - a.score; });
      
      // Cap at 30
      state.results = scored.slice(0, 30);
      
      // Display lyrics
      if (lyricsData) {
        $('lyricsOriginal').value = lyricsData.text;
        $('langBadge').textContent = lyricsData.lang.toUpperCase();
        
        // Translate
        translateToPtBr(lyricsData.text, lyricsData.lang).then(function(translated) {
          $('lyricsTranslation').value = translated;
        }).catch(function() {
          $('lyricsFallback').hidden = false;
          var gtLink = 'https://translate.google.com/?sl=auto&tl=pt&text=' + 
            encodeURIComponent(lyricsData.text.substr(0, 1000));
          $('googleTranslateLink').setAttribute('href', gtLink);
        });
      }
      
      // Render results
      renderResults(songInput, mbResults);
      setStatus('Busca concluída. ' + state.results.length + ' resultado(s) encontrado(s).');
    });
  }

  function renderResults(songInput, mbRecordings) {
    $('resultsBody').textContent = '';
    
    if (state.results.length === 0) {
      var msg = document.createElement('p');
      msg.className = 'placeholder-text';
      msg.textContent = "Nenhuma faixa de " + state.canonicalName + " contém '" + songInput + "'. Tente outro trecho do título ou da letra.";
      $('resultsBody').appendChild(msg);
      
      // Show title suggestions from MusicBrainz
      if (mbRecordings && mbRecordings.length > 0) {
        var sugHeader = document.createElement('p');
        sugHeader.style.cssText = 'font-size:12px;color:var(--text-muted);padding:8px 0;';
        sugHeader.textContent = 'Sugestões de títulos:';
        $('resultsBody').appendChild(sugHeader);
        
        $('suggestions').hidden = false;
        $('suggestions').textContent = '';
        mbRecordings.slice(0, 5).forEach(function(r) {
          var btn = document.createElement('button');
          btn.className = 'suggestion-btn';
          btn.textContent = r.title;
          btn.addEventListener('click', function() {
            $('songInput').value = r.title;
            $('suggestions').hidden = true;
            executeSearch();
          });
          $('suggestions').appendChild(btn);
        });
      }
      return;
    }
    
    $('suggestions').hidden = true;
    
    state.results.forEach(function(r, idx) {
      var row = document.createElement('div');
      row.className = 'result-row';
      
      var info = document.createElement('div');
      info.className = 'result-info';
      
      var title = document.createElement('div');
      title.className = 'result-title';
      title.textContent = r.title;
      info.appendChild(title);
      
      var meta = document.createElement('div');
      meta.className = 'result-meta';
      
      if (r.year) {
        var yearSpan = document.createElement('span');
        yearSpan.textContent = r.year;
        meta.appendChild(yearSpan);
      }
      
      if (r.format) {
        var formatBadge = document.createElement('span');
        formatBadge.className = 'badge badge-format';
        formatBadge.textContent = r.format.toUpperCase();
        if (isLegacyFormat(r.url || '')) {
          formatBadge.className = 'badge badge-legacy';
          formatBadge.textContent = 'Somente .m3u (VLC)';
        }
        meta.appendChild(formatBadge);
      }
      
      var sourceBadge = document.createElement('span');
      sourceBadge.className = 'badge badge-source';
      sourceBadge.textContent = r.source;
      meta.appendChild(sourceBadge);
      
      if (r.relevanceLabel) {
        var relBadge = document.createElement('span');
        relBadge.className = 'badge badge-relevance';
        relBadge.textContent = r.relevanceLabel + ' (' + r.score + ')';
        meta.appendChild(relBadge);
      }
      
      info.appendChild(meta);
      row.appendChild(info);
      
      if (r.url && !r._isMeta) {
        var playBtn = document.createElement('button');
        playBtn.className = 'result-play-btn';
        playBtn.textContent = '▶ Ouvir';
        playBtn.addEventListener('click', function() {
          playTrack(idx);
        });
        row.appendChild(playBtn);
      }
      
      $('resultsBody').appendChild(row);
    });
  }

  // ===== PLAY TRACK =====
  function playTrack(idx) {
    if (idx < 0 || idx >= state.results.length) return;
    var track = state.results[idx];
    if (!track.url) return;
    
    state.currentIndex = idx;
    
    // Resolve URL for archive
    var url = track.url;
    if (track.source === 'Archive.org' && track._id) {
      // Need to find actual audio file - use the download page
      url = 'https://archive.org/download/' + track._id + '/';
    }
    
    // Anti-mute: ensure audio is not muted
    audio.defaultMuted = false;
    audio.muted = false;
    audio.volume = state.volume;
    
    audio.src = url;
    audio.play().catch(function(e) {
      setStatus('Erro ao reproduzir: ' + (e.message || 'formato não suportado'));
    });
    
    // Update display
    $('titleDisplay').textContent = track.title;
    $('artistDisplay').textContent = track.artist;
    $('yearDisplay').textContent = track.year ? '(' + track.year + ')' : '';
    $('marquee').textContent = track.artist + ' — ' + track.title + (track.year ? ' (' + track.year + ')' : '') + '  ★  ';
    
    // Active track bar
    $('activeTrackBar').hidden = false;
    $('activeTrackInfo').textContent = '▶ ' + track.artist + ' — ' + track.title;
    $('expandResultsBtn').textContent = 'Expandir resultados (' + state.results.length + ')';
    
    // Cover art
    fetchCover(track.artist, track.title, track.mbid || '').then(function(coverUrl) {
      if (coverUrl && isValidUrl(coverUrl)) {
        $('coverArt').setAttribute('src', coverUrl);
      } else {
        // SVG fallback
        $('coverArt').setAttribute('src', 'data:image/svg+xml,' + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">' +
          '<rect fill="#1a1a2e" width="200" height="200"/>' +
          '<circle cx="100" cy="100" r="60" fill="none" stroke="#333" stroke-width="2"/>' +
          '<circle cx="100" cy="100" r="15" fill="#333"/>' +
          '<text x="100" y="170" text-anchor="middle" fill="#666" font-size="12">Sem capa</text></svg>'
        ));
      }
    });
    
    // Fetch composer credits
    if (track.mbid) {
      fetchComposerCredits(track.mbid).then(function(credits) {
        renderCredits(credits);
      });
    }
    
    // Fetch year if not known
    if (!track.year && track.mbid) {
      fetchYear(track.artist, track.title, track.mbid).then(function(year) {
        if (year) {
          $('yearDisplay').textContent = '(' + year + ')';
          track.year = year;
        }
      });
    }
    
    // Collapse results
    collapseResults();
    
    setStatus('Reproduzindo: ' + track.artist + ' — ' + track.title);
  }

  function renderCredits(credits) {
    var info = $('composerInfo');
    info.textContent = '';
    if (!credits) return;
    
    if (credits.performers.length > 0) {
      var line = document.createElement('div');
      line.className = 'credit-line';
      var label = document.createElement('span');
      label.className = 'credit-label';
      label.textContent = 'Intérprete: ';
      line.appendChild(label);
      line.appendChild(document.createTextNode(credits.performers.join(', ')));
      info.appendChild(line);
    }
    if (credits.composers.length > 0) {
      var line2 = document.createElement('div');
      line2.className = 'credit-line';
      var label2 = document.createElement('span');
      label2.className = 'credit-label';
      label2.textContent = 'Compositor(es): ';
      line2.appendChild(label2);
      line2.appendChild(document.createTextNode(credits.composers.join(', ')));
      info.appendChild(line2);
    }
    if (credits.lyricists.length > 0) {
      var line3 = document.createElement('div');
      line3.className = 'credit-line';
      var label3 = document.createElement('span');
      label3.className = 'credit-label';
      label3.textContent = 'Letrista(s): ';
      line3.appendChild(label3);
      line3.appendChild(document.createTextNode(credits.lyricists.join(', ')));
      info.appendChild(line3);
    }
    if (credits.arrangers.length > 0) {
      var line4 = document.createElement('div');
      line4.className = 'credit-line';
      var label4 = document.createElement('span');
      label4.className = 'credit-label';
      label4.textContent = 'Arranjador(es): ';
      line4.appendChild(label4);
      line4.appendChild(document.createTextNode(credits.arrangers.join(', ')));
      info.appendChild(line4);
    }
    
    if (info.childNodes.length === 0) {
      info.textContent = 'Créditos não disponíveis.';
    }
  }

  // ===== RESULTS COLLAPSE/EXPAND =====
  function collapseResults() {
    state.resultsCollapsed = true;
    state.scrollPos = $('resultsBody').scrollTop;
    $('resultsBody').classList.add('collapsed');
    $('activeTrackBar').hidden = false;
  }

  function expandResults() {
    state.resultsCollapsed = false;
    $('resultsBody').classList.remove('collapsed');
    $('resultsBody').scrollTop = state.scrollPos;
  }

  // ===== TRANSPORT CONTROLS =====
  function playNext() {
    if (state.currentIndex < state.results.length - 1) {
      playTrack(state.currentIndex + 1);
    }
  }

  function playPrev() {
    if (state.currentIndex > 0) {
      playTrack(state.currentIndex - 1);
    }
  }

  // ===== M3U GENERATOR =====
  function generateM3U() {
    if (state.results.length === 0) {
      $('m3uPreview').textContent = '# Nenhuma faixa nos resultados.';
      return;
    }
    
    var lines = ['#EXTM3U'];
    
    state.results.forEach(function(r) {
      if (!r.url || r._isMeta) return;
      if (isSample(r.url, r.duration, r.title)) return;
      if (!passesArtistFilterForM3U(r)) return;
      
      var genre = r.genre || 'Unknown';
      var year = r.year || '';
      var dur = Math.round(r.duration) || -1;
      
      lines.push('#EXTGENRE:' + genre);
      if (year) lines.push('#EXTYEAR:' + year);
      lines.push('#EXTINF:' + dur + ',' + r.artist + ' - ' + r.title + 
        (genre !== 'Unknown' ? ' [Gênero: ' + genre + ']' : '') + 
        (year ? ' | Ano: ' + year : '') + ']');
      lines.push(r.url);
    });
    
    var content = lines.join('\n');
    $('m3uPreview').textContent = content;
    return content;
  }

  function passesArtistFilterForM3U(r) {
    var rArtist = norm(r.artist || '');
    var cNorm = norm(state.canonicalName);
    if (rArtist === cNorm) return true;
    if (state.aliases.some(function(a) { return norm(a) === rArtist; })) return true;
    return false;
  }

  function copyM3U() {
    var content = $('m3uPreview').textContent;
    if (!content) return;
    
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(content).then(function() {
        setStatus('Playlist copiada para a área de transferência.');
      }).catch(function() {
        fallbackCopy(content);
      });
    } else {
      fallbackCopy(content);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      setStatus('Playlist copiada (fallback).');
    } catch(e) {
      setStatus('Não foi possível copiar. Selecione manualmente.');
    }
    document.body.removeChild(ta);
  }

  function downloadM3U() {
    var content = $('m3uPreview').textContent;
    if (!content) return;
    
    var blob = new Blob([content], { type: 'audio/x-mpegurl' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'playlist.m3u';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function() {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
    setStatus('Playlist baixada: playlist.m3u');
  }

  // ===== CLOCK =====
  function updateClock() {
    var now = new Date();
    var h = now.getHours().toString().padStart(2, '0');
    var m = now.getMinutes().toString().padStart(2, '0');
    $('oledClock').textContent = h + ':' + m;
  }

  // ===== DIRECT URL =====
  function loadDirectUrl() {
    var url = $('directUrl').value.trim();
    if (!url || !isValidUrl(url)) {
      setStatus('URL inválida. Use apenas http(s).');
      return;
    }
    
    audio.defaultMuted = false;
    audio.muted = false;
    audio.volume = state.volume;
    audio.src = url;
    audio.play().catch(function(e) {
      setStatus('Erro ao carregar URL: ' + (e.message || 'formato não suportado'));
    });
    
    $('titleDisplay').textContent = 'Stream direto';
    $('artistDisplay').textContent = '';
    $('marquee').textContent = 'Stream direto — ' + url.substr(0, 60) + '...';
    setStatus('Carregando stream...');
  }

  // ===== CONTEXT MENU BLOCK ON DECK =====
  function blockContextMenu() {
    var deck = $('playerDeck');
    if (deck) {
      deck.addEventListener('contextmenu', function(e) { e.preventDefault(); });
    }
  }

  // ===== KEYBOARD SHORTCUTS =====
  function initKeyboard() {
    document.addEventListener('keydown', function(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.isPlaying) { audio.pause(); }
        else { audio.play().catch(function(){}); }
      }
      if (e.code === 'Escape') {
        if (!$('immersiveOverlay').hidden) {
          $('exitImmersive').click();
        }
      }
    });
  }

  // ===== INIT =====
  function init() {
    initAudio();
    initVisualizer();
    initKeyboard();
    blockContextMenu();
    updateClock();
    setInterval(updateClock, 10000);
    
    // Search form
    $('searchForm').addEventListener('submit', function(e) {
      e.preventDefault();
      executeSearch();
    });
    
    // Transport controls
    $('playBtn').addEventListener('click', function() {
      audio.defaultMuted = false;
      audio.muted = false;
      audio.volume = state.volume;
      audio.play().catch(function(){});
    });
    
    $('pauseBtn').addEventListener('click', function() { audio.pause(); });
    
    $('stopBtn').addEventListener('click', function() {
      audio.pause();
      audio.currentTime = 0;
      state.isPlaying = false;
    });
    
    $('prevBtn').addEventListener('click', playPrev);
    $('nextBtn').addEventListener('click', playNext);
    
    $('loopBtn').addEventListener('click', function() {
      state.isLooping = !state.isLooping;
      this.classList.toggle('active', state.isLooping);
      audio.loop = state.isLooping;
    });
    
    $('muteBtn').addEventListener('click', function() {
      state.isMuted = !state.isMuted;
      audio.muted = state.isMuted;
      this.textContent = state.isMuted ? '🔇' : '🔊';
      this.classList.toggle('active', state.isMuted);
    });
    
    // Volume slider
    $('volumeSlider').addEventListener('input', function() {
      state.volume = this.value / 100;
      audio.volume = state.volume;
      audio.defaultMuted = false;
      audio.muted = false;
    });
    
    // Speed slider
    $('speedSlider').addEventListener('input', function() {
      state.speed = this.value / 100;
      audio.playbackRate = state.speed;
      $('speedValue').textContent = state.speed.toFixed(1) + 'x';
    });
    
    // Direct URL
    $('directUrlBtn').addEventListener('click', loadDirectUrl);
    
    // Immersive
    $('immersiveBtn').addEventListener('click', enterImmersive);
    $('exitImmersive').addEventListener('click', function() {
      $('immersiveOverlay').hidden = true;
    });
    
    // Results expand/collapse
    $('expandResultsBtn').addEventListener('click', expandResults);
    
    // M3U
    $('m3uGenerate').addEventListener('click', generateM3U);
    $('m3uCopy').addEventListener('click', copyM3U);
    $('m3uDownload').addEventListener('click', downloadM3U);
    
    // Set initial volume display
    audio.volume = state.volume;
    audio.defaultMuted = false;
    audio.muted = false;
    
    setStatus('Pronto. Preencha os campos e clique em Buscar.');
  }

  // Boot
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
