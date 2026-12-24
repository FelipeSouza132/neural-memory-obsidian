import { PluginSettingTab, Setting, type App } from 'obsidian';
import type NeuralMemoryPlugin from './main';
import { t, type LanguageChoice, type Msg } from './i18n';
import { DEFAULT_RELATIONS, type RelationOptions } from './index/relations';
import { IRIS, type VisualSettings } from './visual';

const SOPRO_URL = 'https://getsopro.com.br/?utm_source=neural-memory';

export type QualityChoice = 'auto' | 'ultra' | 'high' | 'medium' | 'low';

export interface NeuralMemorySettings {
  language: LanguageChoice;
  maxFps: number;
  quality: QualityChoice;
  showInferred: boolean;
  openOnSelect: boolean;
  excludedFolders: string[];
  relations: RelationOptions;
  /** tudo o que o painel Ajustes controla (ver src/visual.ts) */
  visual: VisualSettings;
}

export const DEFAULT_SETTINGS: NeuralMemorySettings = {
  language: 'auto',
  maxFps: 30,
  quality: 'auto',
  showInferred: true,
  openOnSelect: true,
  excludedFolders: ['.trash'],
  relations: { ...DEFAULT_RELATIONS },
  visual: { ...IRIS },
};

export class NeuralMemorySettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: NeuralMemoryPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = async (rebuild = false) => {
      await this.plugin.saveSettings();
      if (rebuild) this.plugin.requestRebuild();
      else this.plugin.applyLiveSettings();
    };
    containerEl.empty();

    new Setting(containerEl)
      .setName(t('Idioma'))
      .setDesc(t('Automático: segue o idioma do Obsidian.'))
      .addDropdown((d) =>
        d.addOptions({ auto: t('Automático'), pt: 'Português', en: 'English' })
          .setValue(s.language)
          .onChange(async (v) => {
            s.language = v as LanguageChoice;
            await this.plugin.saveSettings();
            this.plugin.applyLanguage();
            this.display();
          }),
      );

    new Setting(containerEl).setName(t('Desempenho')).setHeading();
    new Setting(containerEl)
      .setName(t('Limite de quadros'))
      .setDesc(t('Menos quadros, menos bateria. A rede só é desenhada com a aba aberta e visível.'))
      .addDropdown((d) => {
        for (const v of [15, 24, 30, 45, 60]) d.addOption(String(v), `${v} fps`);
        d.setValue(String(s.maxFps)).onChange(async (v) => { s.maxFps = Number(v); await save(); });
      });
    new Setting(containerEl)
      .setName(t('Qualidade'))
      .setDesc(t('Automática: baixa sozinha quando os quadros atrasam.'))
      .addDropdown((d) =>
        d.addOptions({ auto: t('Automática'), ultra: t('Ultra'), high: t('Alta'), medium: t('Média'), low: t('Baixa') })
          .setValue(s.quality)
          .onChange(async (v) => { s.quality = v as QualityChoice; await save(); }),
      );
    new Setting(containerEl)
      .setName(t('Aparência da rede'))
      .setDesc(t('Fundo, distâncias, ligações, pulsos, neurônios, câmera e luz ficam no botão de ajustes, no alto da própria rede.'))
      .addButton((b) => b.setButtonText(t('Abrir a rede')).onClick(() => void this.plugin.activateView(true)));

    new Setting(containerEl).setName(t('Sugestões')).setHeading();
    new Setting(containerEl)
      .setName(t('Mostrar sugestões'))
      .setDesc(t('Além dos links que você escreveu, a rede mostra ligações sugeridas pelo plugin. Elas nunca são gravadas nas notas.'))
      .addToggle((t) => t.setValue(s.showInferred).onChange(async (v) => { s.showInferred = v; await save(true); }));
    new Setting(containerEl)
      .setName(t('Rigor das sugestões'))
      .setDesc(t('Mais alto: menos sugestões, mais certeiras.'))
      .addSlider((sl) => sl.setLimits(0.2, 0.8, 0.02).setValue(s.relations.threshold).setDynamicTooltip()
        .onChange(async (v) => { s.relations.threshold = v; await save(true); }));
    new Setting(containerEl)
      .setName(t('Sugestões por nota'))
      .addSlider((sl) => sl.setLimits(1, 8, 1).setValue(s.relations.perNote).setDynamicTooltip()
        .onChange(async (v) => { s.relations.perNote = v; await save(true); }));
    const toggle = (name: Msg, key: 'useTags' | 'useProps' | 'useContext' | 'useSemantic', desc: Msg) =>
      new Setting(containerEl).setName(t(name)).setDesc(t(desc))
        .addToggle((t) => t.setValue(s.relations[key]).onChange(async (v) => { s.relations[key] = v; await save(true); }));
    toggle('Por tags', 'useTags', 'Tags em comum, as raras pesam mais.');
    toggle('Por propriedades', 'useProps', 'Mesmo valor numa propriedade (datas ficam de fora).');
    toggle('Por contexto', 'useContext', 'Notas citadas pela mesma nota, ou que citam a mesma nota.');
    toggle('Por semelhança de texto', 'useSemantic', 'TF-IDF local, sem modelo nem internet.');

    new Setting(containerEl).setName(t('Notas')).setHeading();
    new Setting(containerEl)
      .setName(t('Abrir a nota ao selecionar'))
      .setDesc(t('Clique num neurônio abre a nota ao lado. Desligado: só pelo cartão ou com duplo clique.'))
      .addToggle((t) => t.setValue(s.openOnSelect).onChange(async (v) => { s.openOnSelect = v; await save(); }));
    new Setting(containerEl)
      .setName(t('Pastas excluídas'))
      .setDesc(t('Uma por linha. Os "arquivos excluídos" do Obsidian também ficam de fora.'))
      .addTextArea((ta) => {
        ta.setValue(s.excludedFolders.join('\n')).onChange(async (v) => {
          s.excludedFolders = v.split('\n').map((x) => x.trim()).filter(Boolean);
          await save(true);
        });
        ta.inputEl.rows = 5;
      });

    // menção estática a outro produto do autor: só aqui, e declarada no README (regra do diretório do Obsidian)
    new Setting(containerEl).setName(t('Sobre')).setHeading();
    new Setting(containerEl)
      .setName(t('Do mesmo criador'))
      .setDesc(createFragment((f) => {
        f.createEl('a', { text: 'Sopro', href: SOPRO_URL, attr: { target: '_blank', rel: 'noopener' } });
        f.appendText(`: ${t('ditado por voz 100% local para Windows e Obsidian. 50 ditados grátis, depois licença única.')}`);
      }));
  }
}
