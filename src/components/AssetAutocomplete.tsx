import React, { useState, useEffect, useRef } from 'react';
import { Search, Plus, RefreshCw, Loader2, CheckCircle2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { assetService, B3Asset } from '../services/assetService';

interface AssetAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  onSelect: (asset: B3Asset) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
}

export const AssetAutocomplete: React.FC<AssetAutocompleteProps> = ({
  value,
  onChange,
  onSelect,
  placeholder = "Ex: PETR4, MXRF11",
  className = "",
  required = false
}) => {
  const [results, setResults] = useState<B3Asset[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isValid, setIsValid] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    // Check if current value is a valid ticker
    setIsValid(assetService.validateTicker(value));
  }, [value]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.toUpperCase();
    onChange(val);

    if (timeoutRef.current) clearTimeout(timeoutRef.current);

    if (val.length >= 2) {
      setIsOpen(true);
      setIsSearching(true);
      
      timeoutRef.current = setTimeout(async () => {
        try {
          const searchResults = await assetService.searchAssets(val);
          setResults(searchResults);
        } catch (error) {
          console.error("Autocomplete search error:", error);
        } finally {
          setIsSearching(false);
        }
      }, 400); // Debounce 400ms
    } else {
      setResults([]);
      setIsOpen(false);
      setIsSearching(false);
    }
  };

  const handleSelect = (asset: B3Asset) => {
    onSelect(asset);
    setIsOpen(false);
    setResults([]);
  };

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      <div className="relative group">
        <div className={`absolute -inset-0.5 bg-gradient-to-r ${isValid ? 'from-emerald-500/20 to-emerald-500/10' : 'from-zinc-800 to-zinc-900'} rounded-2xl blur opacity-0 group-focus-within:opacity-100 transition duration-500`} />
        <div className="relative">
          <input
            required={required}
            type="text"
            placeholder={placeholder}
            value={value}
            onChange={handleInputChange}
            onFocus={() => value.length >= 2 && results.length > 0 && setIsOpen(true)}
            className={`w-full bg-zinc-950/50 border ${isValid ? 'border-emerald-500/30' : 'border-zinc-800/50'} rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black tracking-tight placeholder:text-zinc-700`}
          />
          <div className="absolute right-6 top-1/2 -translate-y-1/2 flex items-center gap-3">
            {isSearching ? (
              <Loader2 size={18} className="text-emerald-500 animate-spin" />
            ) : isValid ? (
              <CheckCircle2 size={18} className="text-emerald-500" />
            ) : (
              <Search size={18} className="text-zinc-600" />
            )}
          </div>
        </div>
      </div>

      <AnimatePresence>
        {isOpen && results.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            className="absolute z-[110] w-full mt-3 bg-zinc-900/95 backdrop-blur-2xl border border-zinc-800/50 rounded-2xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.5)] max-h-64 overflow-y-auto no-scrollbar"
          >
            <div className="p-2 border-b border-white/5 bg-white/5">
              <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] px-3">Resultados Sugeridos</p>
            </div>
            {results.map((asset, i) => (
              <button
                key={asset.ticker}
                type="button"
                onClick={() => handleSelect(asset)}
                className="w-full flex items-center justify-between p-4 hover:bg-emerald-500/10 transition-all text-left border-b border-zinc-800/30 last:border-0 group/item"
              >
                <div className="flex items-center gap-4">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-black text-xs border border-white/5 shadow-inner ${
                    asset.type === 'FII' ? 'bg-blue-500/10 text-blue-400' : 
                    asset.type === 'ETF' ? 'bg-amber-500/10 text-amber-400' :
                    asset.type === 'BDR' ? 'bg-purple-500/10 text-purple-400' :
                    'bg-emerald-500/10 text-emerald-400'
                  }`}>
                    {asset.ticker.substring(0, 2)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-black text-white text-sm group-hover/item:text-emerald-400 transition-colors tracking-tight">{asset.ticker}</p>
                      <span className={`text-[7px] font-black px-1.5 py-0.5 rounded uppercase tracking-tighter ${
                        asset.type === 'FII' ? 'bg-blue-500/20 text-blue-400' : 
                        asset.type === 'ETF' ? 'bg-amber-500/20 text-amber-400' :
                        asset.type === 'BDR' ? 'bg-purple-500/20 text-purple-400' :
                        'bg-emerald-500/20 text-emerald-400'
                      }`}>
                        {asset.type}
                      </span>
                    </div>
                    <p className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mt-0.5 truncate max-w-[180px]">{asset.name}</p>
                  </div>
                </div>
                <div className="p-2 bg-zinc-800/50 rounded-lg group-hover/item:bg-emerald-500 group-hover/item:text-black transition-all shadow-lg">
                  <Plus size={14} />
                </div>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
