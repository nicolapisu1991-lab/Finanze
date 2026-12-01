# Finanze

Gestionale di finanze personali: un'app web installabile che salva i dati **solo nel browser del dispositivo** (IndexedDB).
Non ha server e non usa cookie di tracciamento: questo repository contiene solo il codice, nessun dato.

Le funzioni principali:
- conti separati con saldo e trasferimenti tra conti;
- categorie e regole automatiche;
- riepilogo mensile;
- import CSV/Excel con deduplica e riconciliazione;
- aggiunta rapida via URL, per le automazioni da notifica;
- backup cifrato (AES-GCM) con unione dei dati tra dispositivi.
