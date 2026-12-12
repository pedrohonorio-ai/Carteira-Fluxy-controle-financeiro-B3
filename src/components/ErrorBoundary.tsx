import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertCircle, RefreshCw, Home } from 'lucide-react';
import { reportClientError } from '../lib/errorReport';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
    reportClientError('react-boundary', error);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, error: null });
    window.location.href = '/';
  };

  public render() {
    if (this.state.hasError) {
      let errorMessage = "Ocorreu um erro inesperado no sistema.";
      let isPermissionError = false;

      try {
        if (this.state.error?.message) {
          const parsed = JSON.parse(this.state.error.message);
          if (parsed.error && parsed.error.includes('Missing or insufficient permissions')) {
            errorMessage = "Você não tem permissão para realizar esta operação ou acessar estes dados.";
            isPermissionError = true;
          }
        }
      } catch (e) {
        // Not a JSON error, use default or raw message
        if (this.state.error?.message.includes('permission')) {
          errorMessage = "Erro de permissão detectado. Verifique seu acesso.";
          isPermissionError = true;
        }
      }

      return (
        <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-6 font-sans">
          <div className="max-w-2xl w-full relative">
            {/* Background Glows */}
            <div className="absolute top-0 left-0 w-96 h-96 bg-red-500/10 blur-[120px] rounded-full -ml-48 -mt-48" />
            <div className="absolute bottom-0 right-0 w-96 h-96 bg-purple-500/10 blur-[120px] rounded-full -mr-48 -mb-48" />

            <div className="relative bg-zinc-900/40 backdrop-blur-3xl border border-white/10 rounded-[3rem] p-12 shadow-2xl overflow-hidden">
              <div className="flex flex-col items-center text-center space-y-8">
                <div className="p-6 bg-red-500/10 rounded-3xl border border-red-500/20">
                  <AlertCircle className="text-red-500" size={48} />
                </div>

                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-3">
                    <div className="h-px w-8 bg-red-500/50" />
                    <span className="text-[10px] font-black text-red-500 uppercase tracking-[0.4em]">System Error Detected</span>
                    <div className="h-px w-8 bg-red-500/50" />
                  </div>
                  <h1 className="text-5xl font-black text-white tracking-tighter leading-tight">
                    OPS! ALGO DEU <span className="text-red-500">ERRADO.</span>
                  </h1>
                  <p className="text-zinc-400 text-lg font-medium max-w-md mx-auto leading-relaxed">
                    {errorMessage}
                  </p>
                </div>

                {this.state.error && (
                  <div className="w-full bg-black/40 rounded-2xl p-6 border border-white/5 overflow-x-auto">
                    <p className="text-[10px] font-black text-zinc-600 uppercase tracking-widest mb-3 text-left">Error Log Output</p>
                    <code className="text-xs text-red-400/80 font-mono block text-left whitespace-pre-wrap">
                      {this.state.error.message.length > 200 
                        ? this.state.error.message.substring(0, 200) + '...' 
                        : this.state.error.message}
                    </code>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-4 w-full sm:w-auto pt-4">
                  <button
                    onClick={this.handleReset}
                    className="flex items-center justify-center gap-3 px-8 py-4 bg-white text-black rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-zinc-200 transition-all active:scale-95 group"
                  >
                    <RefreshCw size={16} className="group-hover:rotate-180 transition-transform duration-500" />
                    Recarregar Sistema
                  </button>
                  <button
                    onClick={this.handleGoHome}
                    className="flex items-center justify-center gap-3 px-8 py-4 bg-zinc-800 text-white rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-zinc-700 transition-all active:scale-95"
                  >
                    <Home size={16} />
                    Voltar ao Início
                  </button>
                </div>

                {isPermissionError && (
                  <p className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] pt-4">
                    Se o problema persistir, entre em contato com o suporte.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
